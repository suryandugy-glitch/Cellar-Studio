/**
 * Cellar Relay — Idempotent Submission Store & Request Guard Helpers
 *
 * Supports durable PostgreSQL persistence through Supabase REST API when
 * CELLAR_SUPABASE_URL and CELLAR_SUPABASE_SERVICE_ROLE_KEY are configured.
 * Falls back cleanly to an atomic in-memory Map clearly flagged as
 * persistence: "ephemeral-memory" so deployments never pretend ephemeral
 * memory is durable storage.
 */

import { createHash, randomUUID } from 'node:crypto';

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  return '{' + Object.keys(value)
    .sort()
    .filter(k => value[k] !== undefined)
    .map(k => JSON.stringify(k) + ':' + canonicalJson(value[k]))
    .join(',') + '}';
}

export function computePayloadHash(payload) {
  return createHash('sha256').update(canonicalJson(payload ?? {})).digest('hex');
}

export function isValidKey(key) {
  return typeof key === 'string' && key.length >= 8 && key.length <= 128 && /^[A-Za-z0-9_.:-]+$/.test(key);
}

/**
 * Extract client identifier safely for per-IP rate limiting.
 */
export function getClientKey(req) {
  const fwd = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const realIp = String(req.headers?.['x-real-ip'] || '').trim();
  return fwd || realIp || req.socket?.remoteAddress || 'local';
}

/**
 * Bounded sliding-window in-memory rate limiter with amortized cleanup.
 * Protects public endpoints from retry storms and spoofed-IP memory growth.
 */
export function createRateLimiter({ maxRequests = 60, windowMs = 60000, maxBuckets = 5000 } = {}) {
  const buckets = new Map();
  let lastSweep = 0;
  return {
    check(key, now = Date.now()) {
      const cutoff = now - windowMs;
      // Amortized background sweep so we don't scan all buckets on every request.
      if (buckets.size >= maxBuckets || (now - lastSweep > windowMs && buckets.size > 256)) {
        lastSweep = now;
        for (const [k, list] of buckets.entries()) {
          if (!list.length || list[list.length - 1] <= cutoff) buckets.delete(k);
        }
        // Hard FIFO cap if still saturated by active unique keys.
        while (buckets.size >= maxBuckets) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey === undefined) break;
          buckets.delete(oldestKey);
        }
      }

      let recent = buckets.get(key);
      if (recent) {
        // Fast path: drop expired entries from front without allocating a new array when possible.
        let dropCount = 0;
        while (dropCount < recent.length && recent[dropCount] <= cutoff) dropCount++;
        if (dropCount > 0) recent.splice(0, dropCount);
      } else {
        recent = [];
      }

      if (recent.length >= maxRequests) {
        const retryAfterSec = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
        buckets.set(key, recent);
        return { allowed: false, remaining: 0, retryAfterSec };
      }
      recent.push(now);
      buckets.set(key, recent);
      return { allowed: true, remaining: Math.max(0, maxRequests - recent.length), retryAfterSec: 0 };
    },
    size() {
      return buckets.size;
    },
    reset() {
      buckets.clear();
      lastSweep = 0;
    },
  };
}

/**
 * Strict CORS allowlist helper. Returns the matched origin only when
 * explicitly allowed via CELLAR_RELAY_ALLOWED_ORIGINS (comma-separated).
 */
export function resolveAllowedOrigin(req, env = process.env) {
  const origin = String(req.headers?.origin || '').trim();
  if (!origin) return null;
  const rawList = String(env.CELLAR_RELAY_ALLOWED_ORIGINS || '').trim();
  if (!rawList) return null;
  const allowed = rawList.split(',').map(v => v.trim()).filter(Boolean);
  return allowed.includes(origin) ? origin : null;
}

const memoryRecords = new Map();
const memoryLocks = new Set();

export class MemoryRelayStore {
  constructor({ records = memoryRecords, locks = memoryLocks, maxRecords = 10000 } = {}) {
    this.records = records;
    this.locks = locks;
    this.maxRecords = Math.max(10, Number(maxRecords) || 10000);
    this.persistence = 'ephemeral-memory';
  }

  async getByKey(idempotencyKey) {
    const rec = this.records.get(idempotencyKey);
    return rec ? structuredClone(rec) : null;
  }

  async reserveAndCreate({ idempotencyKey, operationId, applicationId, formId, payloadHash, payloadSummary, clientCreatedAt }) {
    if (this.locks.has(idempotencyKey)) {
      return { outcome: 'in_progress' };
    }
    const existing = this.records.get(idempotencyKey);
    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        return { outcome: 'conflict', existing: structuredClone(existing) };
      }
      return { outcome: 'replay', existing: structuredClone(existing) };
    }

    this.locks.add(idempotencyKey);
    try {
      const acceptedAt = new Date().toISOString();
      const record = {
        receiptId: `rcpt_${randomUUID()}`,
        operationId: operationId || `op_${randomUUID()}`,
        idempotencyKey,
        applicationId: applicationId || 'cellar-relay-web',
        formId: formId || 'default',
        payloadHash,
        payloadSummary,
        clientCreatedAt: clientCreatedAt || acceptedAt,
        acceptedAt,
        status: 'DELIVERED',
        persistence: this.persistence,
      };
      this.records.set(idempotencyKey, record);
      while (this.records.size > this.maxRecords) {
        const oldestKey = this.records.keys().next().value;
        if (oldestKey === undefined) break;
        this.records.delete(oldestKey);
      }
      return { outcome: 'created', record: structuredClone(record) };
    } finally {
      this.locks.delete(idempotencyKey);
    }
  }

  count() {
    return this.records.size;
  }
}

export class SupabaseRelayStore {
  constructor({ url, serviceRoleKey, table = 'relay_submissions', fetchImpl = globalThis.fetch }) {
    this.url = url.replace(/\/+$/, '');
    this.serviceRoleKey = serviceRoleKey;
    this.table = table;
    this.fetchImpl = fetchImpl;
    this.persistence = 'supabase-postgres';
  }

  _headers(extra = {}) {
    return {
      apikey: this.serviceRoleKey,
      Authorization: `Bearer ${this.serviceRoleKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...extra,
    };
  }

  _toRecord(row) {
    return {
      receiptId: row.receipt_id,
      operationId: row.operation_id,
      idempotencyKey: row.idempotency_key,
      applicationId: row.application_id,
      formId: row.form_id,
      payloadHash: row.payload_hash,
      payloadSummary: row.payload_summary || {},
      clientCreatedAt: row.client_created_at,
      acceptedAt: row.accepted_at,
      status: row.status || 'DELIVERED',
      persistence: this.persistence,
    };
  }

  async getByKey(idempotencyKey) {
    const endpoint = `${this.url}/rest/v1/${encodeURIComponent(this.table)}?idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&select=*&limit=1`;
    const response = await this.fetchImpl(endpoint, { method: 'GET', headers: this._headers() });
    if (!response.ok) {
      throw new Error(`Supabase lookup failed (${response.status})`);
    }
    const rows = await response.json();
    return Array.isArray(rows) && rows[0] ? this._toRecord(rows[0]) : null;
  }

  async reserveAndCreate({ idempotencyKey, operationId, applicationId, formId, payloadHash, payloadSummary, clientCreatedAt }) {
    // Fast path: insert directly first to avoid a redundant GET round-trip (2x lower write latency)
    // and close the TOCTOU race window; fall back to lookup only on 409 Conflict.
    const acceptedAt = new Date().toISOString();
    const row = {
      receipt_id: `rcpt_${randomUUID()}`,
      operation_id: operationId || `op_${randomUUID()}`,
      idempotency_key: idempotencyKey,
      application_id: applicationId || 'cellar-relay-web',
      form_id: formId || 'default',
      payload_hash: payloadHash,
      payload_summary: payloadSummary,
      client_created_at: clientCreatedAt || acceptedAt,
      accepted_at: acceptedAt,
      status: 'DELIVERED',
    };

    const endpoint = `${this.url}/rest/v1/${encodeURIComponent(this.table)}`;
    const response = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: this._headers({ Prefer: 'return=representation' }),
      body: JSON.stringify(row),
    });

    if (response.status === 409) {
      const winner = await this.getByKey(idempotencyKey);
      if (!winner) return { outcome: 'in_progress' };
      return winner.payloadHash !== payloadHash
        ? { outcome: 'conflict', existing: winner }
        : { outcome: 'replay', existing: winner };
    }

    if (!response.ok) {
      throw new Error(`Supabase insert failed (${response.status})`);
    }

    const rows = await response.json();
    const inserted = Array.isArray(rows) && rows[0] ? this._toRecord(rows[0]) : this._toRecord(row);
    return { outcome: 'created', record: inserted };
  }
}

export function createRelayStore(env = process.env) {
  const url = env.CELLAR_SUPABASE_URL?.trim();
  const serviceRoleKey = env.CELLAR_SUPABASE_SERVICE_ROLE_KEY?.trim();
  const table = env.CELLAR_RELAY_TABLE?.trim() || 'relay_submissions';
  if (url && serviceRoleKey && /^https:\/\//.test(url)) {
    return new SupabaseRelayStore({ url, serviceRoleKey, table });
  }
  return new MemoryRelayStore();
}
