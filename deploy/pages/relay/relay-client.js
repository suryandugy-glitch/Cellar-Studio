/**
 * Cellar Relay — Public Developer SDK
 *
 * Minimal, local-first JavaScript/TypeScript SDK for draft recovery,
 * network health monitoring, offline submission queuing, and safe
 * idempotent retries.
 *
 * Example:
 *   const relay = new CellarRelay({
 *     applicationId: 'example-app',
 *     endpoint: '/api/relay/submit',
 *   });
 *   relay.enableDraftRecovery('contact-form');
 *   relay.onNetworkChange((status) => console.log(status));
 *   await relay.submit({ formId: 'contact-form', payload: formData });
 */

import { createDefaultStorage, STORES } from './indexeddb-adapter.js';
import { DraftManager } from './draft-manager.js';
import { NetworkMonitor } from './network-monitor.js';
import { QueueManager } from './queue-manager.js';
import { RecoveryManager } from './recovery-manager.js';
import { NetworkSimulator } from './network-simulator.js';
import { RetryEngine } from './retry-engine.js';
import { BackgroundManager } from './background-manager.js';

export { SUBMISSION_STATES, STATE_META, canTransition } from './relay-state-machine.js';
export { BackgroundManager, SYNC_TAG, PERIODIC_SYNC_TAG } from './background-manager.js';
export { createTransferCapsule, inspectTransferCapsule, openTransferCapsule, buildCapsuleUrl, CAPSULE_PREFIX } from './transfer-capsule.js';
export { encodeQrMatrix, renderQrSvg } from './qr-svg.js';
export { NETWORK_STATES, NETWORK_LABELS } from './network-monitor.js';
export { SIMULATION_PRESETS } from './network-simulator.js';
export { classifyField, isEligibleField, sanitizePayloadForLog } from './sensitive-fields.js';
export { hashPayload, canonicalize, generateId, isValidIdempotencyKey } from './idempotency-manager.js';
export { calculateBackoffMs, parseRetryAfterMs, classifyOutcome } from './retry-engine.js';
export { IndexedDBAdapter, MemoryStorageAdapter, RelayStorageError } from './indexeddb-adapter.js';
export { DRAFT_TEMPLATES } from './draft-manager.js';
export { isVaultSupported, encryptText, decryptText } from './crypto-vault.js';
export {
  analyzeDraft,
  summarizeDraft,
  suggestTitle,
  suggestTags,
  classifyPriority,
  extractActionItems,
  scanSensitiveLeaks,
  analyzeReadability,
  triageSubmissionFailure,
  answerLocalQuestion,
  redactSensitiveText,
} from './relay-ai.js';
export {
  parseCsv,
  parseDataFile,
  detectSensitiveColumns,
  validateCsvAgainstContract,
  rowsToSafePayloads,
} from './csv-import.js';

const SETTINGS_RECORD_ID = 'relay-settings';

function normalizeApiBaseUrl(raw = '') {
  const val = String(raw || '').trim().replace(/\/+$/, '');
  if (!val) return '';
  let parsed;
  try {
    parsed = new URL(val);
  } catch {
    throw new Error('API base URL must be empty (same-origin) or a valid https:// URL.');
  }
  const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error('Use https:// for remote servers (http:// is allowed only for localhost / 127.0.0.1).');
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

export const DEFAULT_SETTINGS = Object.freeze({
  badNetworkMode: false,
  debounceMs: 350,
  maxRetries: 5,
  timeoutMs: 10000,
  retentionDays: 30,
  probeIntervalMs: 30000,
  autoFlushOnReconnect: true,
  backgroundMode: false,
  backgroundNotifications: false,
  apiBaseUrl: '',
});

export class CellarRelay {
  constructor(config = {}) {
    this.applicationId = String(config.applicationId || 'default-app');
    this.apiBaseUrl = normalizeApiBaseUrl(config.apiBaseUrl || config.settings?.apiBaseUrl || '');
    const prefix = this.apiBaseUrl;
    this.endpoint = config.endpoint || `${prefix}/api/relay/submit`;
    this.batchEndpoint = config.batchEndpoint || `${prefix}/api/relay/batch`;
    this.statusEndpoint = config.statusEndpoint || `${prefix}/api/relay/status`;
    this.verifyEndpoint = config.verifyEndpoint || `${prefix}/api/relay/verify`;
    this.healthEndpoint = config.healthEndpoint || `${prefix}/api/relay/health`;
    this.statsEndpoint = config.statsEndpoint || `${prefix}/api/relay/stats`;
    this._customEndpoints = {
      endpoint: Boolean(config.endpoint),
      batchEndpoint: Boolean(config.batchEndpoint),
      statusEndpoint: Boolean(config.statusEndpoint),
      verifyEndpoint: Boolean(config.verifyEndpoint),
      healthEndpoint: Boolean(config.healthEndpoint),
      statsEndpoint: Boolean(config.statsEndpoint),
    };
    this.storage = config.storage || createDefaultStorage();
    this.settings = { ...DEFAULT_SETTINGS, ...(config.settings || {}), apiBaseUrl: this.apiBaseUrl };

    this.retryEngine = new RetryEngine({
      maxRetries: this.settings.maxRetries,
      timeoutMs: this.settings.timeoutMs,
    });
    this.drafts = new DraftManager(this.storage, {
      debounceMs: this.settings.debounceMs,
      retentionDays: this.settings.retentionDays,
    });
    this.network = new NetworkMonitor({
      probeUrl: this.healthEndpoint,
      probeIntervalMs: this.settings.probeIntervalMs,
      enableBackgroundProbes: config.enableBackgroundProbes !== false,
      fetchImpl: config.fetchImpl,
    });
    this.queue = new QueueManager(this.storage, {
      applicationId: this.applicationId,
      endpoint: this.endpoint,
      batchEndpoint: this.batchEndpoint,
      statusEndpoint: this.statusEndpoint,
      verifyEndpoint: this.verifyEndpoint,
      fetchImpl: config.fetchImpl,
      retryEngine: this.retryEngine,
      networkMonitor: this.network,
    });
    this.recovery = new RecoveryManager(this.drafts, this.queue);
    this.simulator = new NetworkSimulator({ networkMonitor: this.network });
    this.background = new BackgroundManager();
    this._readyPromise = null;
    this._unsubReconnect = null;
    this._unsubQueueSync = null;
  }

  async init() {
    if (this._readyPromise) return this._readyPromise;
    this._readyPromise = (async () => {
      await this.storage.open();
      const saved = await this.storage.get(STORES.settings, SETTINGS_RECORD_ID).catch(() => null);
      if (saved?.values) {
        this.settings = { ...DEFAULT_SETTINGS, ...saved.values };
        this._applySettings();
      }
      await this.drafts.pruneExpired().catch(() => {});
      await this.queue.recoverInterrupted().catch(() => {});

      this._unsubReconnect = this.network.onChange(snapshot => {
        if (snapshot.reason === 'recovered' && this.settings.autoFlushOnReconnect && !snapshot.simulated) {
          this.queue.flushQueue({ onlySafe: true }).catch(() => {});
        }
      });
      this._unsubQueueSync = this.queue.onChange(event => {
        if (event.type === 'enqueued' || event.type === 'queued-offline' || event.type === 'retry-scheduled') {
          this.background.registerOneOffSync().catch(() => {});
        }
      });
      if (this.settings.backgroundMode) {
        this.background.registerPeriodicSync().catch(() => {});
      }
      this.network.start({ immediateProbe: true });
      return this;
    })();
    return this._readyPromise;
  }

  _applySettings() {
    this.drafts.setBadNetworkMode(this.settings.badNetworkMode);
    this.drafts.updateOptions({
      debounceMs: this.settings.debounceMs,
      retentionDays: this.settings.retentionDays,
    });
    this.network.setBadNetworkMode(this.settings.badNetworkMode);
    this.network.options.probeIntervalMs = this.settings.probeIntervalMs;
    this.network.options.keepAliveInBackground = Boolean(this.settings.backgroundMode);
    this.retryEngine.updateConfig({
      maxRetries: this.settings.maxRetries,
      timeoutMs: this.settings.timeoutMs,
    });
    if (this.settings.apiBaseUrl !== undefined) {
      try {
        const clean = normalizeApiBaseUrl(this.settings.apiBaseUrl);
        this.apiBaseUrl = clean;
        if (!this._customEndpoints.endpoint) this.endpoint = `${clean}/api/relay/submit`;
        if (!this._customEndpoints.batchEndpoint) this.batchEndpoint = `${clean}/api/relay/batch`;
        if (!this._customEndpoints.statusEndpoint) this.statusEndpoint = `${clean}/api/relay/status`;
        if (!this._customEndpoints.verifyEndpoint) this.verifyEndpoint = `${clean}/api/relay/verify`;
        if (!this._customEndpoints.healthEndpoint) this.healthEndpoint = `${clean}/api/relay/health`;
        if (!this._customEndpoints.statsEndpoint) this.statsEndpoint = `${clean}/api/relay/stats`;
        this.network.options.probeUrl = this.healthEndpoint;
        this.queue.options.endpoint = this.endpoint;
        this.queue.options.batchEndpoint = this.batchEndpoint;
        this.queue.options.statusEndpoint = this.statusEndpoint;
        this.queue.options.verifyEndpoint = this.verifyEndpoint;
      } catch { /* keep previous valid base URL */ }
    }
    if (typeof globalThis.document?.documentElement?.setAttribute === 'function') {
      if (this.settings.badNetworkMode) {
        globalThis.document.documentElement.setAttribute('data-relay-bad-network', 'true');
      } else {
        globalThis.document.documentElement.removeAttribute('data-relay-bad-network');
      }
    }
  }

  async updateSettings(partial = {}) {
    await this.init();
    const next = { ...this.settings, ...partial };
    if (partial.apiBaseUrl !== undefined) {
      next.apiBaseUrl = normalizeApiBaseUrl(partial.apiBaseUrl);
    }
    this.settings = next;
    this._applySettings();
    await this.storage.put(STORES.settings, {
      id: SETTINGS_RECORD_ID,
      values: this.settings,
      updatedAt: new Date().toISOString(),
    });
    return { ...this.settings };
  }

  getApiBaseUrl() {
    return this.apiBaseUrl || '';
  }

  async setApiBaseUrl(url = '') {
    const clean = normalizeApiBaseUrl(url);
    this._customEndpoints = {
      endpoint: false,
      batchEndpoint: false,
      statusEndpoint: false,
      verifyEndpoint: false,
      healthEndpoint: false,
      statsEndpoint: false,
    };
    return this.updateSettings({ apiBaseUrl: clean });
  }

  async fetchServerStats() {
    const fetchImpl = this.network.options.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== 'function') return null;
    try {
      const res = await fetchImpl(this.statsEndpoint, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  async setBadNetworkMode(enabled) {
    return this.updateSettings({ badNetworkMode: Boolean(enabled) });
  }

  async setBackgroundMode(enabled, options = {}) {
    const flag = Boolean(enabled);
    const updated = await this.updateSettings({
      backgroundMode: flag,
      ...(options.notifications !== undefined ? { backgroundNotifications: Boolean(options.notifications) } : {}),
    });
    let periodicSync = { registered: false, reason: 'disabled' };
    if (flag) {
      await this.background.registerOneOffSync();
      periodicSync = await this.background.registerPeriodicSync();
      this.network._scheduleNextProbe();
    } else {
      await this.background.unregisterPeriodicSync();
    }
    return { settings: updated, periodicSync };
  }

  getBackgroundStatus() {
    return {
      ...this.background.getCapabilities(),
      backgroundMode: Boolean(this.settings.backgroundMode),
      backgroundNotifications: Boolean(this.settings.backgroundNotifications),
    };
  }

  async triggerBackgroundSync() {
    await this.init();
    const registered = await this.background.registerOneOffSync();
    const swResult = await this.background.triggerBackgroundFlush();
    if (swResult.handledBySw) return { ...swResult, registered };
    const flushed = await this.queue.flushQueue({ onlySafe: true });
    return {
      handledBySw: false,
      registered,
      attempted: flushed.length,
      delivered: flushed.filter(r => r?.status === 'DELIVERED').length,
    };
  }

  enableDraftRecovery(formIdOrElement, options = {}) {
    let formId;
    let element;
    if (typeof formIdOrElement === 'string') {
      formId = formIdOrElement;
      element = typeof globalThis.document?.getElementById === 'function'
        ? globalThis.document.getElementById(formIdOrElement)
        : null;
    } else {
      element = formIdOrElement;
      formId = options.formId || element?.id || element?.getAttribute?.('name') || 'default';
    }
    if (!element) {
      throw new Error(`CellarRelay: form element "${formId}" not found.`);
    }
    return this.drafts.attachForm(formId, element, options);
  }

  onNetworkChange(callback) {
    return this.network.onChange(callback);
  }

  onQueueChange(callback) {
    return this.queue.onChange(callback);
  }

  onDraftChange(callback) {
    return this.drafts.onChange(callback);
  }

  async submit({ formId = 'default', payload = {}, endpoint = null, safeToRetry = true, priority = 'normal', idempotencyKey = null, draftId = null, metadata = {}, skipDuplicateGuard = false }) {
    await this.init();
    return this.queue.submit({ formId, payload, endpoint, safeToRetry, priority, idempotencyKey, draftId, metadata, skipDuplicateGuard });
  }

  async flushQueue() {
    await this.init();
    return this.queue.flushQueue({ onlySafe: true });
  }

  async flushBatch(options = {}) {
    await this.init();
    return this.queue.flushBatch(options);
  }

  async verifyBatch(options = {}) {
    await this.init();
    return this.queue.verifyBatch(options);
  }

  async retry(operationId) {
    await this.init();
    return this.queue.manualRetry(operationId);
  }

  async cancel(operationId) {
    await this.init();
    return this.queue.cancel(operationId);
  }

  async checkStatus(operationId) {
    await this.init();
    return this.queue.verifyStatus(operationId);
  }

  async getDrafts(formId = null) {
    await this.init();
    return this.drafts.getDrafts(formId);
  }

  async deleteDraft(draftId) {
    await this.init();
    return this.drafts.deleteDraft(draftId);
  }

  async restoreDraftVersion(draftId, versionIndex = 0) {
    await this.init();
    return this.drafts.restoreVersion(draftId, versionIndex);
  }

  async exportReceipt(operationId) {
    await this.init();
    const record = await this.queue.get(operationId);
    if (!record?.receipt) return null;
    return JSON.stringify({
      exportedAt: new Date().toISOString(),
      product: 'Cellar Relay',
      operationId: record.operationId,
      idempotencyKey: record.idempotencyKey,
      status: record.status,
      receipt: record.receipt,
    }, null, 2);
  }

  async clearAllData() {
    await this.init();
    await this.storage.clearAll();
    this.settings = { ...DEFAULT_SETTINGS };
    this._applySettings();
  }

  async getStorageUsage() {
    await this.init();
    return this.storage.estimateUsage();
  }

  async requestPersistentStorage() {
    if (typeof globalThis.navigator?.storage?.persist === 'function') {
      try {
        return await globalThis.navigator.storage.persist();
      } catch {
        return false;
      }
    }
    return false;
  }

  async importBackupJSON(rawJson, options = {}) {
    await this.init();
    return this.recovery.importDraftsFromJSON(rawJson, options);
  }

  async clearCompletedQueue() {
    await this.init();
    return this.queue.clearCompleted();
  }

  async createDraftFromTemplate(templateId) {
    await this.init();
    return this.drafts.createFromTemplate(templateId);
  }

  async toggleDraftPin(draftId) {
    await this.init();
    return this.drafts.togglePin(draftId);
  }

  async duplicateDraft(draftId) {
    await this.init();
    return this.drafts.duplicateDraft(draftId);
  }

  async updateDraftTags(draftId, tags) {
    await this.init();
    return this.drafts.updateTags(draftId, tags);
  }

  async getDraftTags() {
    await this.init();
    return this.drafts.getAllTags();
  }

  async filterDrafts(options = {}) {
    await this.init();
    return this.drafts.filterDrafts(options);
  }

  async getDraftVersionDiff(draftId, versionIndex = 0) {
    await this.init();
    return this.drafts.getVersionDiff(draftId, versionIndex);
  }

  async exportEncryptedBackup(passphrase) {
    await this.init();
    return this.recovery.exportEncryptedBackup(passphrase);
  }

  async importEncryptedBackup(rawJson, passphrase, options = {}) {
    await this.init();
    return this.recovery.importEncryptedBackup(rawJson, passphrase, options);
  }

  async getWorkspaceStats() {
    await this.init();
    return this.recovery.getStats();
  }

  async autoTagDraft(draftId) {
    await this.init();
    return this.drafts.autoTagDraft(draftId);
  }

  async mergeDrafts(targetId, sourceIds) {
    await this.init();
    return this.drafts.mergeDrafts(targetId, sourceIds);
  }

  async bulkDeleteDrafts(ids) {
    await this.init();
    return this.drafts.bulkDelete(ids);
  }

  async verifyAllUnknown() {
    await this.init();
    return this.queue.verifyAllUnknown();
  }

  async pruneStaleQueue(maxAgeDays = 30) {
    await this.init();
    return this.queue.pruneStale(maxAgeDays);
  }

  async archiveDraft(draftId, archived = true) {
    await this.init();
    return this.drafts.archiveDraft(draftId, archived);
  }

  async unarchiveDraft(draftId) {
    await this.init();
    return this.drafts.unarchiveDraft(draftId);
  }

  async findAndReplaceInDraft(draftId, search, replacement = '', options = {}) {
    await this.init();
    return this.drafts.findAndReplace(draftId, search, replacement, options);
  }

  async importQueueJSON(rawJson, options = {}) {
    await this.init();
    return this.queue.importQueueFromJSON(rawJson, options);
  }

  async exportQueueCurl(operationId) {
    await this.init();
    return this.queue.exportCurlCommand(operationId);
  }

  async renameDraft(draftId, newTitle) {
    await this.init();
    return this.drafts.renameDraft(draftId, newTitle);
  }

  async cleanupDraftWhitespace(draftId) {
    await this.init();
    return this.drafts.cleanupWhitespace(draftId);
  }

  async getDraftStorageBreakdown() {
    await this.init();
    return this.drafts.getStorageBreakdown();
  }

  /**
   * Privacy-safe diagnostics snapshot (NEVER includes draft text or payloads).
   */
  async exportDiagnostics() {
    await this.init();
    const [usage, stats, drafts] = await Promise.all([
      this.storage.estimateUsage(),
      this.queue.getStats(),
      this.drafts.getDrafts(),
    ]);
    return JSON.stringify({
      generatedAt: new Date().toISOString(),
      product: 'Cellar Relay',
      version: '5.1.0',
      note: 'Privacy-safe diagnostics: contains metadata counts only, zero draft or payload contents.',
      network: {
        status: this.network.getSnapshot().status,
        browserOnline: this.network.getSnapshot().browserOnline,
        persistence: this.network.getSnapshot().persistence,
        stats: this.network.getSnapshot().stats,
      },
      storage: {
        kind: usage.kind,
        usageBytes: usage.usage,
        quotaBytes: usage.quota,
        persistent: usage.persistent,
      },
      counts: {
        drafts: drafts.length,
        pinnedDrafts: drafts.filter(d => d.pinned).length,
        queue: stats,
      },
      settings: { ...this.settings },
    }, null, 2);
  }

  destroy() {
    if (this._unsubReconnect) this._unsubReconnect();
    if (this._unsubQueueSync) this._unsubQueueSync();
    this.background.destroy();
    this.network.stop();
    this.drafts.destroy();
    this.queue.destroy();
  }
}

export default CellarRelay;
