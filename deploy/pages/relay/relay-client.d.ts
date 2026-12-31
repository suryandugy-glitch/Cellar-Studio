/**
 * TypeScript definitions for the Cellar Relay JavaScript SDK.
 */

export type SubmissionState =
  | 'DRAFT'
  | 'QUEUED'
  | 'SENDING'
  | 'DELIVERED'
  | 'RETRY_WAIT'
  | 'FAILED'
  | 'CANCELLED'
  | 'STATUS_UNKNOWN';

export type NetworkHealthState =
  | 'online'
  | 'slow'
  | 'unstable'
  | 'reconnecting'
  | 'offline';

export type SimulationPresetId =
  | 'normal'
  | 'slow'
  | 'intermittent'
  | 'offline'
  | 'highLatency'
  | 'serverFailure'
  | 'timeout'
  | 'duplicate';

export interface NetworkSnapshot {
  status: NetworkHealthState;
  realStatus: NetworkHealthState;
  label: string;
  color: 'green' | 'yellow' | 'red' | 'blue';
  simulated: boolean;
  latencyMs: number | null;
  lastCheckedAt: string | null;
  persistence: string;
  online: boolean;
  browserOnline: boolean;
  reason?: string;
  history: Array<{
    at: string;
    ok: boolean;
    latencyMs: number | null;
    status?: number;
    source: string;
    note?: string;
  }>;
}

export interface DraftRecord {
  id: string;
  formId: string;
  title: string;
  fields: Record<string, string>;
  charCount: number;
  sourceUrl: string;
  createdAt: string;
  updatedAt: string;
  savedExplicitly: boolean;
  pinned?: boolean;
  archived?: boolean;
  tags?: string[];
  versions?: Array<{ at: string; title: string; fields: Record<string, string> }>;
}

export interface DraftVersionDiff {
  versionIndex: number;
  versionAt: string | null;
  versionTitle: string;
  added: number;
  removed: number;
  unchanged: number;
  lines: Array<{ type: 'added' | 'removed' | 'same'; text: string }>;
}

export interface WorkspaceStats {
  totalDrafts: number;
  pinnedDrafts: number;
  totalVersions: number;
  totalWords: number;
  uniqueTags: number;
  oldestDraftAt: string | null;
  queue: Record<string, number>;
}

export interface SubmissionReceipt {
  id: string;
  operationId: string;
  idempotencyKey: string;
  receiptId: string;
  acceptedAt: string;
  idempotentReplay: boolean;
  persistence: string;
  simulated: boolean;
  status: number;
  verifiedViaStatus?: boolean;
}

export interface QueueRecord {
  id: string;
  operationId: string;
  idempotencyKey: string;
  payloadHash: string;
  applicationId: string;
  formId: string;
  draftId: string | null;
  endpoint: string;
  method: string;
  safeToRetry: boolean;
  payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
  status: SubmissionState;
  retryCount: number;
  maxRetries: number;
  createdAt: string;
  updatedAt: string;
  nextRetryAt: string | null;
  lastError: string;
  receipt: SubmissionReceipt | null;
  simulated: boolean;
}

export interface RelaySettings {
  badNetworkMode: boolean;
  debounceMs: number;
  maxRetries: number;
  timeoutMs: number;
  retentionDays: number;
  probeIntervalMs: number;
  autoFlushOnReconnect: boolean;
  backgroundMode: boolean;
  backgroundNotifications: boolean;
  apiBaseUrl: string;
}

export interface BackgroundStatus {
  serviceWorker: boolean;
  backgroundSync: boolean;
  periodicSync: boolean;
  notificationPermission: string;
  canInstall: boolean;
  isInstalled: boolean;
  backgroundMode: boolean;
  backgroundNotifications: boolean;
}

export interface RelayConfig {
  applicationId?: string;
  apiBaseUrl?: string;
  endpoint?: string;
  batchEndpoint?: string;
  statusEndpoint?: string;
  verifyEndpoint?: string;
  healthEndpoint?: string;
  statsEndpoint?: string;
  enableBackgroundProbes?: boolean;
  settings?: Partial<RelaySettings>;
  fetchImpl?: typeof fetch;
}

export interface SubmitOptions {
  formId?: string;
  payload: Record<string, unknown>;
  endpoint?: string;
  safeToRetry?: boolean;
  priority?: 'high' | 'normal' | 'low';
  idempotencyKey?: string;
  draftId?: string;
  metadata?: Record<string, unknown>;
  skipDuplicateGuard?: boolean;
}

export interface SubmitResult {
  record: QueueRecord;
  delivered: boolean;
  queuedOffline?: boolean;
  duplicatePrevented?: boolean;
}

export interface DraftBinding {
  flush(explicit?: boolean): Promise<DraftRecord | null>;
  detach(): void;
  excludedFields: Array<{ key: string; reason: string }>;
}

export declare class CellarRelay {
  readonly applicationId: string;
  readonly endpoint: string;
  constructor(config?: RelayConfig);
  init(): Promise<this>;
  updateSettings(partial: Partial<RelaySettings>): Promise<RelaySettings>;
  getApiBaseUrl(): string;
  setApiBaseUrl(url?: string): Promise<RelaySettings>;
  fetchServerStats(): Promise<Record<string, unknown> | null>;
  setBadNetworkMode(enabled: boolean): Promise<RelaySettings>;
  setBackgroundMode(enabled: boolean, options?: { notifications?: boolean }): Promise<{ settings: RelaySettings; periodicSync: { registered: boolean; reason?: string } }>;
  getBackgroundStatus(): BackgroundStatus;
  triggerBackgroundSync(): Promise<{ handledBySw: boolean; registered: boolean; attempted: number; delivered: number }>;
  enableDraftRecovery(
    formIdOrElement: string | HTMLFormElement,
    options?: {
      formId?: string;
      autoRestore?: boolean;
      draftId?: string;
      onSaved?: (draft: DraftRecord | null, error?: Error) => void;
      onRestored?: (draft: DraftRecord, result: { restoredCount: number; skippedCount: number; pendingOffer?: boolean }) => void;
      onExcluded?: (excluded: Array<{ key: string; reason: string }>) => void;
    }
  ): DraftBinding;
  onNetworkChange(callback: (snapshot: NetworkSnapshot) => void): () => void;
  onQueueChange(callback: (event: Record<string, unknown>) => void): () => void;
  onDraftChange(callback: (event: Record<string, unknown>) => void): () => void;
  submit(options: SubmitOptions): Promise<SubmitResult>;
  flushQueue(): Promise<QueueRecord[]>;
  flushBatch(options?: { onlySafe?: boolean; force?: boolean; maxItems?: number }): Promise<{ usedBatch: boolean; attempted: number; delivered: number; conflicted: number; failed: number; results: QueueRecord[] }>;
  verifyBatch(options?: { maxKeys?: number }): Promise<{ usedBatch: boolean; checked: number; verified: number; missing: number }>;
  retry(operationId: string): Promise<QueueRecord | null>;
  cancel(operationId: string): Promise<QueueRecord | null>;
  checkStatus(operationId: string): Promise<{ found: boolean; record: QueueRecord | null; receipt?: SubmissionReceipt }>;
  getDrafts(formId?: string | null): Promise<DraftRecord[]>;
  deleteDraft(draftId: string): Promise<void>;
  restoreDraftVersion(draftId: string, versionIndex?: number): Promise<DraftRecord | null>;
  exportReceipt(operationId: string): Promise<string | null>;
  clearAllData(): Promise<void>;
  getStorageUsage(): Promise<{ usage: number; quota: number | null; persistent: boolean; kind: string }>;
  requestPersistentStorage(): Promise<boolean>;
  importBackupJSON(rawJson: string | Record<string, unknown>, options?: { overwrite?: boolean }): Promise<{ imported: number; skipped: number }>;
  clearCompletedQueue(): Promise<number>;
  createDraftFromTemplate(templateId: string): Promise<DraftRecord>;
  toggleDraftPin(draftId: string): Promise<DraftRecord | null>;
  duplicateDraft(draftId: string): Promise<DraftRecord | null>;
  updateDraftTags(draftId: string, tags: string[] | string): Promise<DraftRecord | null>;
  getDraftTags(): Promise<string[]>;
  filterDrafts(options?: { query?: string; tag?: string; pinnedOnly?: boolean; archivedOnly?: boolean; includeArchived?: boolean }): Promise<DraftRecord[]>;
  getDraftVersionDiff(draftId: string, versionIndex?: number): Promise<DraftVersionDiff | null>;
  exportEncryptedBackup(passphrase: string): Promise<string>;
  importEncryptedBackup(rawJson: string | Record<string, unknown>, passphrase: string, options?: { overwrite?: boolean }): Promise<{ imported: number; skipped: number }>;
  getWorkspaceStats(): Promise<WorkspaceStats>;
  autoTagDraft(draftId: string): Promise<{ draft: DraftRecord; addedTags: string[] } | null>;
  mergeDrafts(targetId: string, sourceIds: string[]): Promise<DraftRecord | null>;
  bulkDeleteDrafts(ids: string[]): Promise<number>;
  verifyAllUnknown(): Promise<{ checked: number; verified: number; results: Array<Record<string, unknown>> }>;
  pruneStaleQueue(maxAgeDays?: number): Promise<number>;
  archiveDraft(draftId: string, archived?: boolean): Promise<DraftRecord | null>;
  unarchiveDraft(draftId: string): Promise<DraftRecord | null>;
  findAndReplaceInDraft(draftId: string, search: string, replacement?: string, options?: { caseSensitive?: boolean; replaceAll?: boolean }): Promise<{ draft: DraftRecord; count: number } | null>;
  importQueueJSON(rawJson: string | Record<string, unknown>, options?: { overwrite?: boolean }): Promise<{ imported: number; skipped: number }>;
  exportQueueCurl(operationId: string): Promise<string | null>;
  renameDraft(draftId: string, newTitle: string): Promise<DraftRecord | null>;
  cleanupDraftWhitespace(draftId: string): Promise<{ draft: DraftRecord; changed: boolean } | null>;
  getDraftStorageBreakdown(): Promise<{ totalDrafts: number; totalBytes: number; items: Array<{ id: string; title: string; formId: string; bytes: number; versions: number; archived: boolean }> }>;
  exportDiagnostics(): Promise<string>;
  destroy(): void;
}

export default CellarRelay;
