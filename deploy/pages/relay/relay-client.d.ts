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
}

export interface RelayConfig {
  applicationId?: string;
  endpoint?: string;
  statusEndpoint?: string;
  healthEndpoint?: string;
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
  setBadNetworkMode(enabled: boolean): Promise<RelaySettings>;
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
  exportDiagnostics(): Promise<string>;
  destroy(): void;
}

export default CellarRelay;
