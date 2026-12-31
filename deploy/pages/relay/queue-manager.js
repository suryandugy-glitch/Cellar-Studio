/**
 * Cellar Relay — Persistent Offline Submission Queue & Cross-Tab Coordinator
 *
 * Guarantees:
 * - State is persisted to IndexedDB BEFORE any request leaves the browser.
 * - Cross-tab locking (Web Locks API + localStorage lease fallback) prevents
 *   multiple tabs from dispatching the same queued operation concurrently.
 * - Interrupted SENDING records from a crash/refresh are recovered to
 *   STATUS_UNKNOWN (never blindly replayed without verification or safe key).
 * - Only destinations marked safeToRetry=true are retried automatically.
 */

import { STORES } from './indexeddb-adapter.js';
import { SUBMISSION_STATES, ACTIVE_STATES, transitionSubmission, canTransition } from './relay-state-machine.js';
import { IdempotencyManager } from './idempotency-manager.js';
import { RetryEngine } from './retry-engine.js';

const LEASE_KEY = 'cellar-relay-queue-lock';
const LEASE_TTL_MS = 15000;

export class QueueManager {
  constructor(storage, options = {}) {
    this.storage = storage;
    this.endpoint = options.endpoint || '/api/relay/submit';
    this.batchEndpoint = options.batchEndpoint || '/api/relay/batch';
    this.statusEndpoint = options.statusEndpoint || '/api/relay/status';
    this.verifyEndpoint = options.verifyEndpoint || '/api/relay/verify';
    this.applicationId = options.applicationId || 'cellar-relay-web';
    this.fetchImpl = options.fetchImpl || (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
    this.idempotency = options.idempotency || new IdempotencyManager();
    this.retryEngine = options.retryEngine || new RetryEngine(options.retryConfig);
    this.networkMonitor = options.networkMonitor || null;
    this.transportInterceptor = options.transportInterceptor || null;
    this.listeners = new Set();
    this.processing = false;
    this.retryTimers = new Map();
    this._inFlight = new Set();
    this.tabId = `tab_${Math.random().toString(36).slice(2, 10)}`;
    this.channel = typeof globalThis.BroadcastChannel === 'function'
      ? new globalThis.BroadcastChannel('cellar-relay-sync')
      : null;

    if (this.channel) {
      this.channel.unref?.();
      this.channel.onmessage = event => {
        if (event.data?.type === 'queue-updated') {
          this._emit({ type: 'remote-sync', source: event.data.source });
        }
      };
    }
  }

  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  _emit(event) {
    for (const listener of this.listeners) {
      try { listener(event); } catch { /* ignore */ }
    }
    if (event.broadcast !== false && this.channel && event.type !== 'remote-sync') {
      try { this.channel.postMessage({ type: 'queue-updated', source: this.tabId }); } catch { /* ignore */ }
    }
  }

  setTransportInterceptor(fn) {
    this.transportInterceptor = typeof fn === 'function' ? fn : null;
  }

  async _withCrossTabLock(operationId, fn) {
    const lockName = `cellar-relay-op-${operationId}`;
    if (typeof globalThis.navigator?.locks?.request === 'function') {
      let acquired = false;
      return globalThis.navigator.locks.request(lockName, { ifAvailable: true }, async lock => {
        if (!lock) return { skipped: true, reason: 'locked-by-another-tab' };
        acquired = true;
        return fn();
      }).then(res => (acquired ? res : { skipped: true, reason: 'locked-by-another-tab' }));
    }

    // Fallback lease via localStorage for browsers without Web Locks API
    try {
      const storage = globalThis.localStorage;
      if (storage) {
        const key = `${LEASE_KEY}:${operationId}`;
        const now = Date.now();
        const existing = JSON.parse(storage.getItem(key) || 'null');
        if (existing && existing.owner !== this.tabId && existing.expiresAt > now) {
          return { skipped: true, reason: 'locked-by-another-tab' };
        }
        storage.setItem(key, JSON.stringify({ owner: this.tabId, expiresAt: now + LEASE_TTL_MS }));
        try {
          return await fn();
        } finally {
          const check = JSON.parse(storage.getItem(key) || 'null');
          if (check?.owner === this.tabId) storage.removeItem(key);
        }
      }
    } catch {
      // Proceed without cross-tab lock if localStorage is restricted
    }
    return fn();
  }

  async recoverInterrupted() {
    const items = await this.getAll();
    let recovered = 0;
    for (const item of items) {
      if (item.status === SUBMISSION_STATES.SENDING) {
        const updated = transitionSubmission(item, SUBMISSION_STATES.STATUS_UNKNOWN, {
          lastError: 'Tab refreshed or closed while sending. Verify status before resending to prevent duplicates.',
          reason: 'interrupted-send-recovery',
        });
        await this.storage.put(STORES.queue, updated);
        recovered++;
      } else if (item.status === SUBMISSION_STATES.RETRY_WAIT && item.safeToRetry) {
        this._scheduleRetry(item);
      }
    }
    if (recovered > 0) this._emit({ type: 'recovered', count: recovered });
    return recovered;
  }

  async getAll() {
    const items = await this.storage.getAll(STORES.queue);
    return items.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
  }

  async get(id) {
    return this.storage.get(STORES.queue, id);
  }

  async enqueue({
    formId = 'default',
    payload = {},
    endpoint = null,
    method = 'POST',
    safeToRetry = true,
    priority = 'normal',
    idempotencyKey = null,
    draftId = null,
    metadata = {},
    skipDuplicateGuard = false,
  }) {
    const validPriority = ['high', 'normal', 'low'].includes(priority) ? priority : 'normal';
    const bundle = await this.idempotency.createKeyBundle(formId, payload, idempotencyKey);

    if (!skipDuplicateGuard && !idempotencyKey) {
      const dup = this.idempotency.checkDuplicateClick(bundle.formId, bundle.payloadHash);
      if (dup) {
        const existing = await this.get(dup.operationId);
        if (existing) {
          this._emit({ type: 'duplicate-click-prevented', record: existing });
          return { record: existing, duplicatePrevented: true };
        }
      }
    }

    const now = new Date().toISOString();
    const record = {
      id: bundle.operationId,
      operationId: bundle.operationId,
      idempotencyKey: bundle.idempotencyKey,
      payloadHash: bundle.payloadHash,
      applicationId: this.applicationId,
      formId: bundle.formId,
      draftId,
      endpoint: endpoint || this.endpoint,
      method,
      safeToRetry: Boolean(safeToRetry),
      priority: validPriority,
      payload: structuredClone(payload ?? {}),
      metadata: structuredClone(metadata ?? {}),
      status: SUBMISSION_STATES.QUEUED,
      retryCount: 0,
      maxRetries: this.retryEngine.config.maxRetries,
      createdAt: now,
      updatedAt: now,
      nextRetryAt: null,
      lastError: '',
      receipt: null,
      simulated: false,
      transitions: [{ from: SUBMISSION_STATES.DRAFT, to: SUBMISSION_STATES.QUEUED, at: now, reason: 'Enqueued for delivery' }],
    };

    // Persist BEFORE attempting network dispatch
    await this.storage.put(STORES.queue, record);
    this.idempotency.recordSubmission(bundle.formId, bundle.payloadHash, record.operationId, record.idempotencyKey);
    this._emit({ type: 'enqueued', record });
    return { record, duplicatePrevented: false };
  }

  async submit({
    formId = 'default',
    payload = {},
    endpoint = null,
    safeToRetry = true,
    priority = 'normal',
    idempotencyKey = null,
    draftId = null,
    metadata = {},
    skipDuplicateGuard = false,
  }) {
    const { record, duplicatePrevented } = await this.enqueue({
      formId, payload, endpoint, safeToRetry, priority, idempotencyKey, draftId, metadata, skipDuplicateGuard,
    });
    if (duplicatePrevented) return { record, duplicatePrevented: true, delivered: record.status === SUBMISSION_STATES.DELIVERED };

    const isOffline = this.networkMonitor && !this.networkMonitor.getSnapshot().online;
    if (isOffline && !this.transportInterceptor) {
      this._emit({ type: 'queued-offline', record });
      return { record, queuedOffline: true, delivered: false };
    }

    const updated = await this.processOne(record.id);
    return {
      record: updated,
      delivered: updated?.status === SUBMISSION_STATES.DELIVERED,
      queuedOffline: updated?.status === SUBMISSION_STATES.QUEUED || updated?.status === SUBMISSION_STATES.RETRY_WAIT,
    };
  }

  async _performRequest(record) {
    const body = {
      operationId: record.operationId,
      applicationId: record.applicationId,
      formId: record.formId,
      payload: record.payload,
      clientCreatedAt: record.createdAt,
      simulated: Boolean(record.simulated),
    };
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Idempotency-Key': record.idempotencyKey,
      'X-Relay-Operation-Id': record.operationId,
    };

    if (this.transportInterceptor) {
      return this.transportInterceptor({
        url: record.endpoint,
        method: record.method || 'POST',
        headers,
        body,
        record,
        timeoutMs: this.retryEngine.config.timeoutMs,
        defaultFetch: () => this._fetchWithTimeout(record.endpoint, {
          method: record.method || 'POST',
          headers,
          body: JSON.stringify(body),
        }),
      });
    }

    return this._fetchWithTimeout(record.endpoint, {
      method: record.method || 'POST',
      headers,
      body: JSON.stringify(body),
    });
  }

  async _fetchWithTimeout(url, init) {
    if (!this.fetchImpl) {
      return { ok: false, status: 0, networkError: true, data: null, headers: {} };
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.retryEngine.config.timeoutMs);
    try {
      const response = await this.fetchImpl(url, { ...init, signal: controller.signal });
      let data = null;
      try { data = await response.json(); } catch { data = null; }
      return {
        ok: response.ok,
        status: response.status,
        data,
        retryAfter: response.headers?.get?.('retry-after') || null,
        timedOut: false,
        networkError: false,
      };
    } catch (error) {
      const timedOut = error?.name === 'AbortError';
      return {
        ok: false,
        status: 0,
        data: null,
        error,
        timedOut,
        networkError: !timedOut,
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  _clearRetryTimer(id) {
    const timer = this.retryTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.retryTimers.delete(id);
    }
  }

  _scheduleRetry(record) {
    this._clearRetryTimer(record.id);
    if (!record.nextRetryAt) return;
    const waitMs = Math.max(250, Date.parse(record.nextRetryAt) - Date.now());
    const timer = setTimeout(() => {
      this.retryTimers.delete(record.id);
      this.processOne(record.id).catch(() => {});
    }, waitMs);
    this.retryTimers.set(record.id, timer);
  }

  async processOne(id) {
    this._clearRetryTimer(id);
    if (this._inFlight.has(id)) {
      this._emit({ type: 'lock-skipped', id, reason: 'in-flight-same-tab' });
      return this.get(id);
    }
    this._inFlight.add(id);
    let result;
    try {
      result = await this._withCrossTabLock(id, async () => {
      let record = await this.get(id);
      if (!record) return null;
      if (!canTransition(record.status, SUBMISSION_STATES.SENDING)) return record;

      record = transitionSubmission(record, SUBMISSION_STATES.SENDING, {
        lastError: '',
        nextRetryAt: null,
        reason: `Attempt ${record.retryCount + 1}`,
      });
      await this.storage.put(STORES.queue, record);
      this._emit({ type: 'sending', record });

      const response = await this._performRequest(record);

      // Re-read in case user cancelled while in-flight
      const latest = await this.get(id);
      if (latest?.status === SUBMISSION_STATES.CANCELLED) {
        return latest;
      }

      if (response.simulatedOffline) {
        record = transitionSubmission(record, SUBMISSION_STATES.QUEUED, {
          simulated: true,
          lastError: response.reason || 'Simulated offline mode: saved safely in queue.',
          reason: 'simulated-offline',
        });
        await this.storage.put(STORES.queue, record);
        this._emit({ type: 'queued-offline', record });
        return record;
      }

      const nextRetryCount = response.ok ? record.retryCount : record.retryCount + 1;
      const decision = this.retryEngine.nextDecision(
        record.retryCount,
        {
          status: response.status,
          error: response.error,
          timedOut: response.timedOut,
          networkError: response.networkError,
          safeToRetry: record.safeToRetry,
        },
        response.retryAfter
      );

      if (decision.action === 'deliver') {
        const receipt = {
          id: record.idempotencyKey,
          operationId: record.operationId,
          idempotencyKey: record.idempotencyKey,
          receiptId: response.data?.receiptId || record.operationId,
          acceptedAt: response.data?.acceptedAt || new Date().toISOString(),
          idempotentReplay: Boolean(response.data?.idempotentReplay),
          persistence: response.data?.persistence || (response.simulated ? 'local-simulation' : 'server'),
          simulated: Boolean(response.simulated || response.data?.simulated),
          status: response.status,
        };
        record = transitionSubmission(record, SUBMISSION_STATES.DELIVERED, {
          receipt,
          simulated: receipt.simulated,
          lastError: receipt.idempotentReplay ? 'Idempotent replay: original receipt returned without duplicate write.' : '',
          reason: receipt.idempotentReplay ? 'idempotent-replay' : 'delivered',
        });
        await this.storage.put(STORES.receipts, receipt);
        await this.storage.put(STORES.queue, record);
        this._emit({ type: 'delivered', record, receipt });
        return record;
      }

      if (decision.action === 'mark_unknown') {
        record = transitionSubmission(record, SUBMISSION_STATES.STATUS_UNKNOWN, {
          retryCount: nextRetryCount,
          simulated: Boolean(response.simulated),
          lastError: decision.classification.reason,
          reason: 'timeout-status-unknown',
        });
        await this.storage.put(STORES.queue, record);
        this._emit({ type: 'status-unknown', record });
        return record;
      }

      if (decision.action === 'retry_wait') {
        record = transitionSubmission(record, SUBMISSION_STATES.RETRY_WAIT, {
          retryCount: nextRetryCount,
          simulated: Boolean(response.simulated),
          nextRetryAt: decision.nextRetryAt,
          lastError: `${decision.classification.reason} Retrying in ${Math.ceil(decision.delayMs / 1000)}s.`,
          reason: decision.classification.kind,
        });
        await this.storage.put(STORES.queue, record);
        this._scheduleRetry(record);
        this._emit({ type: 'retry-scheduled', record, delayMs: decision.delayMs });
        return record;
      }

      const errorMessage = response.data?.error || decision.classification.reason;
      record = transitionSubmission(record, SUBMISSION_STATES.FAILED, {
        retryCount: nextRetryCount,
        simulated: Boolean(response.simulated),
        lastError: errorMessage,
        reason: decision.classification.kind,
      });
      await this.storage.put(STORES.queue, record);
      this._emit({ type: 'failed', record });
      return record;
      });
    } finally {
      this._inFlight.delete(id);
    }

    if (result?.skipped) {
      this._emit({ type: 'lock-skipped', id, reason: result.reason });
      return this.get(id);
    }
    return result;
  }

  async _runWithConcurrency(items, worker, concurrency = 3) {
    const limit = Math.max(1, Math.min(8, Number(concurrency) || 3));
    const results = new Array(items.length);
    let cursor = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await worker(items[idx], idx);
      }
    });
    await Promise.all(runners);
    return results;
  }

  async flushQueue({ onlySafe = true, force = false, concurrency = 3, now = Date.now() } = {}) {
    if (this.processing) return [];
    this.processing = true;
    const processed = [];
    try {
      const items = await this.getAll();
      const priorityRank = { high: 0, normal: 1, low: 2 };
      const eligible = items
        .filter(item => {
          if (onlySafe && !item.safeToRetry) return false;
          if (item.status === SUBMISSION_STATES.QUEUED) return true;
          if (item.status === SUBMISSION_STATES.RETRY_WAIT) {
            if (force || !item.nextRetryAt) return true;
            return Date.parse(item.nextRetryAt) <= now;
          }
          return false;
        })
        .sort((a, b) => {
          const pa = priorityRank[a.priority] ?? 1;
          const pb = priorityRank[b.priority] ?? 1;
          if (pa !== pb) return pa - pb;
          return Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0);
        });

      // Process strictly by priority tier (high completes before normal/low),
      // with bounded concurrency inside each tier to eliminate head-of-line blocking.
      for (const tier of ['high', 'normal', 'low']) {
        const bucket = eligible.filter(item => (item.priority || 'normal') === tier);
        if (!bucket.length) continue;
        const batchResults = await this._runWithConcurrency(bucket, item => this.processOne(item.id), concurrency);
        for (const res of batchResults) {
          if (res) processed.push(res);
        }
      }
    } finally {
      this.processing = false;
    }
    return processed;
  }

  async manualRetry(id) {
    let record = await this.get(id);
    if (!record) return null;
    if (record.status === SUBMISSION_STATES.FAILED || record.status === SUBMISSION_STATES.STATUS_UNKNOWN) {
      record = transitionSubmission(record, SUBMISSION_STATES.QUEUED, {
        lastError: 'Manual retry requested by user.',
        nextRetryAt: null,
        reason: 'manual-retry',
      });
      await this.storage.put(STORES.queue, record);
      this._emit({ type: 'manual-retry', record });
    }
    return this.processOne(id);
  }

  async cancel(id) {
    this._clearRetryTimer(id);
    const record = await this.get(id);
    if (!record) return null;
    if (!canTransition(record.status, SUBMISSION_STATES.CANCELLED)) return record;
    const updated = transitionSubmission(record, SUBMISSION_STATES.CANCELLED, {
      nextRetryAt: null,
      lastError: 'Cancelled by user.',
      reason: 'user-cancelled',
    });
    await this.storage.put(STORES.queue, updated);
    this._emit({ type: 'cancelled', record: updated });
    return updated;
  }

  async verifyStatus(id) {
    const record = await this.get(id);
    if (!record || !this.fetchImpl) return { found: false, record };
    try {
      const url = `${this.statusEndpoint}?key=${encodeURIComponent(record.idempotencyKey)}`;
      const response = await this.fetchImpl(url, { method: 'GET', cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!response.ok) return { found: false, status: response.status, record };
      const data = await response.json();
      if (data?.found && data.receipt) {
        if (record.status === SUBMISSION_STATES.DELIVERED) {
          return { found: true, alreadyDelivered: true, record, receipt: data.receipt };
        }
        if (canTransition(record.status, SUBMISSION_STATES.DELIVERED)) {
          const normalizedReceipt = {
            ...data.receipt,
            id: data.receipt.id || record.idempotencyKey,
            idempotencyKey: data.receipt.idempotencyKey || record.idempotencyKey,
            operationId: data.receipt.operationId || record.operationId,
            verifiedViaStatus: true,
          };
          const updated = transitionSubmission(record, SUBMISSION_STATES.DELIVERED, {
            receipt: normalizedReceipt,
            lastError: 'Verified via server status check: submission was already accepted.',
            reason: 'status-verified-delivered',
          });
          await this.storage.put(STORES.receipts, normalizedReceipt);
          await this.storage.put(STORES.queue, updated);
          this._emit({ type: 'delivered', record: updated, receipt: updated.receipt });
          return { found: true, record: updated, receipt: updated.receipt };
        }
        return { found: true, record, receipt: data.receipt };
      }
      return { found: false, data, record };
    } catch (error) {
      return { found: false, error: error.message, record };
    }
  }

  async deleteRecord(id) {
    this._clearRetryTimer(id);
    await this.storage.delete(STORES.queue, id);
    this._emit({ type: 'deleted', id });
  }

  async clearCompleted() {
    const items = await this.getAll();
    const toDelete = items
      .filter(item => item.status === SUBMISSION_STATES.DELIVERED || item.status === SUBMISSION_STATES.CANCELLED)
      .map(item => item.id);
    if (toDelete.length > 0) {
      if (typeof this.storage.deleteMany === 'function') {
        await this.storage.deleteMany(STORES.queue, toDelete);
      } else {
        for (const id of toDelete) await this.storage.delete(STORES.queue, id);
      }
      this._emit({ type: 'cleared-completed', removed: toDelete.length });
    }
    return toDelete.length;
  }

  /**
   * Update the payload of a FAILED submission and requeue it with a fresh
   * idempotency key and canonical SHA-256 hash to avoid 409 payload conflicts.
   */
  async editAndRequeue(id, updatedPayload, { safeToRetry = undefined, priority = undefined } = {}) {
    const record = await this.get(id);
    if (!record) return null;
    if (record.status !== SUBMISSION_STATES.FAILED) {
      throw new Error(`Only FAILED submissions can be edited and requeued (current status: ${record.status}).`);
    }
    if (!updatedPayload || typeof updatedPayload !== 'object' || Array.isArray(updatedPayload)) {
      throw new Error('Updated payload must be a plain object.');
    }
    const bundle = await this.idempotency.createKeyBundle(record.formId, updatedPayload);
    const updated = transitionSubmission(record, SUBMISSION_STATES.QUEUED, {
      payload: structuredClone(updatedPayload),
      payloadHash: bundle.payloadHash,
      idempotencyKey: bundle.idempotencyKey,
      retryCount: 0,
      nextRetryAt: null,
      lastError: 'Payload edited; requeued with a new idempotency key.',
      safeToRetry: safeToRetry !== undefined ? Boolean(safeToRetry) : record.safeToRetry,
      priority: ['high', 'normal', 'low'].includes(priority) ? priority : (record.priority || 'normal'),
      reason: 'edited-and-requeued',
    });
    await this.storage.put(STORES.queue, updated);
    this._emit({ type: 'queued', record: updated });
    return updated;
  }

  /**
   * Flush up to 25 eligible safe submissions in a single HTTP POST to /api/relay/batch.
   * Falls back cleanly to flushQueue() if the remote server does not implement /batch (404/405).
   */
  async flushBatch({ onlySafe = true, force = false, maxItems = 25, now = Date.now() } = {}) {
    if (this.processing || !this.fetchImpl) {
      return { usedBatch: false, attempted: 0, delivered: 0, conflicted: 0, failed: 0, results: [] };
    }
    this.processing = true;
    try {
      const items = await this.getAll();
      const priorityRank = { high: 0, normal: 1, low: 2 };
      const limit = Math.max(1, Math.min(25, Number(maxItems) || 25));
      const eligible = items
        .filter(item => {
          if (item.simulated) return false;
          if (onlySafe && !item.safeToRetry) return false;
          if (item.status === SUBMISSION_STATES.QUEUED) return true;
          if (item.status === SUBMISSION_STATES.RETRY_WAIT) {
            return force || !item.nextRetryAt || Date.parse(item.nextRetryAt) <= now;
          }
          return false;
        })
        .sort((a, b) => {
          const pa = priorityRank[a.priority] ?? 1;
          const pb = priorityRank[b.priority] ?? 1;
          if (pa !== pb) return pa - pb;
          return Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0);
        })
        .slice(0, limit);

      if (!eligible.length) {
        return { usedBatch: true, attempted: 0, delivered: 0, conflicted: 0, failed: 0, results: [] };
      }

      const response = await this.fetchImpl(this.batchEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          items: eligible.map(item => ({
            idempotencyKey: item.idempotencyKey,
            operationId: item.operationId,
            applicationId: item.applicationId,
            formId: item.formId,
            payload: item.payload,
            clientCreatedAt: item.createdAt,
          })),
        }),
      });

      if (response.status === 404 || response.status === 405) {
        this.processing = false;
        const fallback = await this.flushQueue({ onlySafe, force, now });
        return {
          usedBatch: false,
          attempted: fallback.length,
          delivered: fallback.filter(r => r?.status === SUBMISSION_STATES.DELIVERED).length,
          conflicted: 0,
          failed: fallback.filter(r => r?.status === SUBMISSION_STATES.FAILED).length,
          results: fallback,
        };
      }

      const data = await response.json().catch(() => null);
      if (!data || !Array.isArray(data.results)) {
        return { usedBatch: true, attempted: eligible.length, delivered: 0, conflicted: 0, failed: eligible.length, results: [] };
      }

      const byKey = new Map(eligible.map(item => [item.idempotencyKey, item]));
      const updatedRecords = [];
      const newReceipts = [];
      let delivered = 0;
      let conflicted = 0;
      let failed = 0;

      for (const r of data.results) {
        const record = byKey.get(r.idempotencyKey);
        if (!record) continue;
        const sending = canTransition(record.status, SUBMISSION_STATES.SENDING)
          ? transitionSubmission(record, SUBMISSION_STATES.SENDING, { reason: 'batch-dispatch' })
          : record;
        if (r.ok && (r.status === 200 || r.status === 201)) {
          const receipt = {
            id: record.idempotencyKey,
            operationId: record.operationId,
            idempotencyKey: record.idempotencyKey,
            receiptId: r.receiptId || record.operationId,
            acceptedAt: r.acceptedAt || new Date().toISOString(),
            idempotentReplay: Boolean(r.idempotentReplay),
            persistence: data.persistence || 'server',
            simulated: false,
            status: r.status,
          };
          newReceipts.push(receipt);
          updatedRecords.push(transitionSubmission(sending, SUBMISSION_STATES.DELIVERED, {
            receipt,
            lastError: receipt.idempotentReplay ? 'Idempotent replay via batch flush.' : '',
            reason: receipt.idempotentReplay ? 'batch-replay' : 'batch-delivered',
          }));
          delivered++;
        } else if (r.status === 409) {
          updatedRecords.push(transitionSubmission(sending, SUBMISSION_STATES.FAILED, {
            lastError: r.error || 'Batch idempotency conflict (409).',
            reason: 'batch-conflict',
          }));
          conflicted++;
        } else if (r.status === 503) {
          updatedRecords.push(transitionSubmission(sending, SUBMISSION_STATES.RETRY_WAIT, {
            retryCount: (record.retryCount || 0) + 1,
            nextRetryAt: new Date(Date.now() + 5000).toISOString(),
            lastError: 'Batch item received 503; scheduled for retry.',
            reason: 'batch-transient',
          }));
          failed++;
        } else {
          updatedRecords.push(transitionSubmission(sending, SUBMISSION_STATES.FAILED, {
            lastError: r.error || `Batch rejected item (HTTP ${r.status}).`,
            reason: 'batch-failed',
          }));
          failed++;
        }
      }

      if (newReceipts.length) {
        if (typeof this.storage.putMany === 'function') await this.storage.putMany(STORES.receipts, newReceipts);
        else for (const rc of newReceipts) await this.storage.put(STORES.receipts, rc);
      }
      if (updatedRecords.length) {
        if (typeof this.storage.putMany === 'function') await this.storage.putMany(STORES.queue, updatedRecords);
        else for (const rec of updatedRecords) await this.storage.put(STORES.queue, rec);
        this._emit({ type: 'batch-flushed', attempted: eligible.length, delivered, conflicted, failed });
      }

      return { usedBatch: true, attempted: eligible.length, delivered, conflicted, failed, results: updatedRecords };
    } finally {
      this.processing = false;
    }
  }

  /**
   * Reconcile up to 50 STATUS_UNKNOWN records in one POST /api/relay/verify call.
   * Falls back cleanly to verifyAllUnknown() when the server returns 404/405.
   */
  async verifyBatch({ maxKeys = 50 } = {}) {
    if (!this.fetchImpl) return { usedBatch: false, checked: 0, verified: 0, missing: 0 };
    const items = await this.getAll();
    const limit = Math.max(1, Math.min(50, Number(maxKeys) || 50));
    const unknowns = items.filter(i => i.status === SUBMISSION_STATES.STATUS_UNKNOWN).slice(0, limit);
    if (!unknowns.length) return { usedBatch: true, checked: 0, verified: 0, missing: 0 };

    const response = await this.fetchImpl(this.verifyEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ keys: unknowns.map(u => u.idempotencyKey) }),
    });
    if (response.status === 404 || response.status === 405) {
      const fb = await this.verifyAllUnknown();
      return { usedBatch: false, checked: fb.checked, verified: fb.verified, missing: fb.checked - fb.verified };
    }
    const data = await response.json().catch(() => null);
    if (!data || !Array.isArray(data.results)) {
      return { usedBatch: true, checked: unknowns.length, verified: 0, missing: unknowns.length };
    }

    const byKey = new Map(unknowns.map(u => [u.idempotencyKey, u]));
    const updatedRecords = [];
    const newReceipts = [];
    let verified = 0;

    for (const r of data.results) {
      if (!r.found || !r.receipt) continue;
      const record = byKey.get(r.idempotencyKey);
      if (!record || !canTransition(record.status, SUBMISSION_STATES.DELIVERED)) continue;
      const normalized = {
        ...r.receipt,
        id: record.idempotencyKey,
        idempotencyKey: record.idempotencyKey,
        operationId: r.receipt.operationId || record.operationId,
        verifiedViaStatus: true,
      };
      newReceipts.push(normalized);
      updatedRecords.push(transitionSubmission(record, SUBMISSION_STATES.DELIVERED, {
        receipt: normalized,
        lastError: 'Verified via bulk status check: submission was already accepted.',
        reason: 'batch-status-verified',
      }));
      verified++;
    }

    if (newReceipts.length) {
      if (typeof this.storage.putMany === 'function') await this.storage.putMany(STORES.receipts, newReceipts);
      else for (const rc of newReceipts) await this.storage.put(STORES.receipts, rc);
    }
    if (updatedRecords.length) {
      if (typeof this.storage.putMany === 'function') await this.storage.putMany(STORES.queue, updatedRecords);
      else for (const rec of updatedRecords) await this.storage.put(STORES.queue, rec);
      this._emit({ type: 'batch-verified', checked: unknowns.length, verified });
    }
    return { usedBatch: true, checked: unknowns.length, verified, missing: unknowns.length - verified };
  }

  /**
   * Batch-verify every STATUS_UNKNOWN operation against /api/relay/status concurrently.
   */
  async verifyAllUnknown({ concurrency = 4 } = {}) {
    const items = await this.getAll();
    const unknowns = items.filter(i => i.status === SUBMISSION_STATES.STATUS_UNKNOWN);
    const results = await this._runWithConcurrency(
      unknowns,
      async item => ({ id: item.id, ...(await this.verifyStatus(item.id)) }),
      concurrency
    );
    return {
      checked: unknowns.length,
      verified: results.filter(r => r.found).length,
      results,
    };
  }

  /**
   * Export queue & delivery records as portable JSON.
   */
  async exportQueueAsJSON() {
    const items = await this.getAll();
    return JSON.stringify({
      exportedAt: new Date().toISOString(),
      product: 'Cellar Relay',
      kind: 'queue-backup',
      count: items.length,
      submissions: items,
    }, null, 2);
  }

  /**
   * Remove only terminal (DELIVERED/CANCELLED) records older than maxAgeDays.
   */
  async pruneStale(maxAgeDays = 30, now = Date.now()) {
    const maxAgeMs = Math.max(1, Number(maxAgeDays) || 30) * 86400000;
    const items = await this.getAll();
    const toDelete = [];
    for (const item of items) {
      const isTerminal = item.status === SUBMISSION_STATES.DELIVERED || item.status === SUBMISSION_STATES.CANCELLED;
      if (!isTerminal) continue;
      const age = now - Date.parse(item.updatedAt || item.createdAt || 0);
      if (age > maxAgeMs) toDelete.push(item.id);
    }
    if (toDelete.length > 0) {
      if (typeof this.storage.deleteMany === 'function') {
        await this.storage.deleteMany(STORES.queue, toDelete);
      } else {
        for (const id of toDelete) await this.storage.delete(STORES.queue, id);
      }
      this._emit({ type: 'pruned-stale', removed: toDelete.length });
    }
    return toDelete.length;
  }

  /**
   * Return normalized state-transition audit log for a submission record.
   */
  async getAuditTimeline(id) {
    const record = await this.get(id);
    if (!record) return [];
    const transitions = Array.isArray(record.transitions) ? record.transitions : [];
    return transitions.map((step, idx) => ({
      index: idx + 1,
      from: step.from || null,
      to: step.to || record.status,
      at: step.at || record.updatedAt || record.createdAt,
      reason: step.reason || '',
    }));
  }

  /**
   * Safely import queue/history records from exportQueueAsJSON().
   * Validates structure, skips duplicate IDs unless overwrite=true,
   * and enforces known state-machine statuses.
   */
  async importQueueFromJSON(rawJson, { overwrite = false } = {}) {
    let parsed;
    try {
      parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
    } catch {
      throw new Error('Queue backup is not valid JSON.');
    }
    const list = Array.isArray(parsed?.submissions)
      ? parsed.submissions
      : Array.isArray(parsed) ? parsed : null;
    if (!list) throw new Error('Queue JSON must contain a "submissions" array.');
    const validStates = new Set(Object.values(SUBMISSION_STATES));
    let imported = 0;
    let skipped = 0;
    for (const entry of list.slice(0, 200)) {
      if (!entry || typeof entry !== 'object' || typeof entry.operationId !== 'string' || typeof entry.idempotencyKey !== 'string') {
        skipped++;
        continue;
      }
      const id = String(entry.id || entry.operationId).trim().slice(0, 120);
      if (!overwrite && await this.get(id)) {
        skipped++;
        continue;
      }
      const now = new Date().toISOString();
      const record = {
        ...entry,
        id,
        operationId: entry.operationId.slice(0, 120),
        idempotencyKey: entry.idempotencyKey.slice(0, 128),
        status: validStates.has(entry.status) ? entry.status : SUBMISSION_STATES.QUEUED,
        priority: ['high', 'normal', 'low'].includes(entry.priority) ? entry.priority : 'normal',
        payload: entry.payload && typeof entry.payload === 'object' && !Array.isArray(entry.payload) ? entry.payload : {},
        updatedAt: entry.updatedAt || now,
        createdAt: entry.createdAt || now,
      };
      await this.storage.put(STORES.queue, record);
      imported++;
    }
    if (imported > 0) this._emit({ type: 'imported', imported });
    return { imported, skipped };
  }

  /**
   * Generate a shell-escaped cURL command for reproducing a queued submission.
   */
  async exportCurlCommand(id) {
    const record = await this.get(id);
    if (!record) return null;
    const body = JSON.stringify({
      formId: record.formId,
      applicationId: record.applicationId,
      payload: record.payload,
    });
    const safeBody = body.replace(/'/g, "'\\''");
    const safeKey = String(record.idempotencyKey || '').replace(/'/g, "'\\''");
    const safeUrl = String(record.endpoint || this.endpoint).replace(/'/g, "'\\''");
    return `curl -X POST '${safeUrl}' -H 'Content-Type: application/json' -H 'Idempotency-Key: ${safeKey}' -d '${safeBody}'`;
  }

  async getStats() {
    const items = await this.getAll();
    const counts = {
      total: items.length,
      queued: 0,
      sending: 0,
      retryWait: 0,
      delivered: 0,
      failed: 0,
      cancelled: 0,
      unknown: 0,
      active: 0,
    };
    for (const item of items) {
      if (ACTIVE_STATES.has(item.status)) counts.active++;
      switch (item.status) {
        case SUBMISSION_STATES.QUEUED: counts.queued++; break;
        case SUBMISSION_STATES.SENDING: counts.sending++; break;
        case SUBMISSION_STATES.RETRY_WAIT: counts.retryWait++; break;
        case SUBMISSION_STATES.DELIVERED: counts.delivered++; break;
        case SUBMISSION_STATES.FAILED: counts.failed++; break;
        case SUBMISSION_STATES.CANCELLED: counts.cancelled++; break;
        case SUBMISSION_STATES.STATUS_UNKNOWN: counts.unknown++; break;
        default: break;
      }
    }
    return counts;
  }

  destroy() {
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    if (this.channel) {
      try { this.channel.close(); } catch { /* ignore */ }
    }
    this.listeners.clear();
  }
}
