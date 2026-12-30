/**
 * Cellar Relay — Recovery Center Aggregator
 *
 * Combines saved drafts and submission records with search, filtering,
 * and portable JSON/TXT exports.
 */

import { STATE_META, SUBMISSION_STATES } from './relay-state-machine.js';
import { encryptText, decryptText } from './crypto-vault.js';

export class RecoveryManager {
  constructor(draftManager, queueManager) {
    this.draftManager = draftManager;
    this.queueManager = queueManager;
  }

  async listEntries({ query = '', filter = 'all' } = {}) {
    const [drafts, queueItems] = await Promise.all([
      this.draftManager.getDrafts(),
      this.queueManager.getAll(),
    ]);

    const entries = [
      ...drafts.map(draft => ({
        kind: 'draft',
        id: draft.id,
        formId: draft.formId,
        title: draft.title || `Draft (${draft.formId})`,
        pinned: Boolean(draft.pinned),
        tags: Array.isArray(draft.tags) ? draft.tags : [],
        status: SUBMISSION_STATES.DRAFT,
        statusLabel: STATE_META[SUBMISSION_STATES.DRAFT].label,
        tone: STATE_META[SUBMISSION_STATES.DRAFT].tone,
        updatedAt: draft.updatedAt || draft.createdAt,
        retryCount: 0,
        preview: Object.values(draft.fields || {}).filter(Boolean).join(' · ').slice(0, 140),
        raw: draft,
      })),
      ...queueItems.map(item => {
        const meta = STATE_META[item.status] || { label: item.status, tone: 'neutral' };
        const preview = Object.values(item.payload || {}).filter(v => typeof v === 'string' && v.trim()).join(' · ').slice(0, 140);
        return {
          kind: 'submission',
          id: item.id,
          operationId: item.operationId,
          idempotencyKey: item.idempotencyKey,
          formId: item.formId,
          title: item.payload?.subject || item.payload?.name || `Submission (${item.formId})`,
          status: item.status,
          statusLabel: meta.label,
          tone: meta.tone,
          updatedAt: item.updatedAt || item.createdAt,
          retryCount: item.retryCount || 0,
          maxRetries: item.maxRetries || 5,
          lastError: item.lastError || '',
          simulated: Boolean(item.simulated),
          safeToRetry: Boolean(item.safeToRetry),
          preview,
          raw: item,
        };
      }),
    ];

    const normalizedFilter = String(filter || 'all').toLowerCase();
    const filtered = entries.filter(entry => {
      if (normalizedFilter === 'drafts') return entry.kind === 'draft';
      if (normalizedFilter === 'pending') {
        return [SUBMISSION_STATES.QUEUED, SUBMISSION_STATES.SENDING, SUBMISSION_STATES.RETRY_WAIT].includes(entry.status);
      }
      if (normalizedFilter === 'failed') return entry.status === SUBMISSION_STATES.FAILED;
      if (normalizedFilter === 'delivered') return entry.status === SUBMISSION_STATES.DELIVERED;
      if (normalizedFilter === 'unknown') return entry.status === SUBMISSION_STATES.STATUS_UNKNOWN;
      if (normalizedFilter === 'cancelled') return entry.status === SUBMISSION_STATES.CANCELLED;
      return true;
    });

    const term = String(query || '').trim().toLowerCase();
    const searched = term
      ? filtered.filter(entry =>
          [entry.title, entry.formId, entry.preview, entry.id, entry.idempotencyKey, entry.statusLabel, entry.lastError, ...(entry.tags || [])]
            .filter(Boolean)
            .some(value => String(value).toLowerCase().includes(term))
        )
      : filtered;

    return searched.sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
  }

  async exportAllAsJSON() {
    const [drafts, queue] = await Promise.all([
      this.draftManager.getDrafts(),
      this.queueManager.getAll(),
    ]);
    return JSON.stringify({
      exportedAt: new Date().toISOString(),
      product: 'Cellar Relay',
      version: 1,
      notice: 'Local browser export. Review before sharing; this file may contain your draft text.',
      drafts,
      submissions: queue,
    }, null, 2);
  }

  async exportAllAsText() {
    const [drafts, queue] = await Promise.all([
      this.draftManager.getDrafts(),
      this.queueManager.getAll(),
    ]);
    const lines = [
      'Cellar Relay Recovery Export',
      `Exported: ${new Date().toISOString()}`,
      `Drafts: ${drafts.length} | Submissions: ${queue.length}`,
      '========================================',
      '',
    ];
    for (const draft of drafts) {
      lines.push(this.draftManager.exportDraftAsText(draft));
      lines.push('----------------------------------------');
    }
    for (const item of queue) {
      lines.push(`Submission: ${item.operationId}`);
      lines.push(`Status: ${item.status} | Retries: ${item.retryCount}`);
      lines.push(`Idempotency Key: ${item.idempotencyKey}`);
      lines.push(`Updated: ${item.updatedAt}`);
      if (item.lastError) lines.push(`Note: ${item.lastError}`);
      lines.push(`Payload: ${JSON.stringify(item.payload)}`);
      lines.push('----------------------------------------');
    }
    return lines.join('\n').trim() + '\n';
  }

  /**
   * Safely import drafts from a Cellar Relay JSON backup file.
   * Only imports validated draft objects; never executes untrusted code
   * and skips existing identical IDs unless overwrite=true.
   */
  async importDraftsFromJSON(rawJson, { overwrite = false } = {}) {
    let parsed;
    try {
      parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
    } catch {
      throw new Error('Backup file is not valid JSON.');
    }
    const list = Array.isArray(parsed?.drafts)
      ? parsed.drafts
      : Array.isArray(parsed) ? parsed : null;
    if (!list) {
      throw new Error('Backup JSON must contain a "drafts" array.');
    }
    let imported = 0;
    let skipped = 0;
    for (const entry of list.slice(0, 200)) {
      if (!entry || typeof entry !== 'object' || typeof entry.fields !== 'object' || Array.isArray(entry.fields)) {
        skipped++;
        continue;
      }
      const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim().slice(0, 120) : null;
      if (id && !overwrite) {
        const existing = await this.draftManager.getDraft(id);
        if (existing) {
          skipped++;
          continue;
        }
      }
      const cleanFields = {};
      for (const [k, v] of Object.entries(entry.fields)) {
        if (typeof k === 'string' && typeof v === 'string') {
          cleanFields[k.slice(0, 80)] = v.slice(0, 100000);
        }
      }
      await this.draftManager.saveDraft({
        formId: typeof entry.formId === 'string' ? entry.formId.slice(0, 80) : 'imported',
        draftId: id || undefined,
        title: typeof entry.title === 'string' ? entry.title.slice(0, 120) : 'Imported draft',
        fields: cleanFields,
        explicit: true,
      });
      imported++;
    }
    return { imported, skipped };
  }

  async exportAllAsMarkdown() {
    const drafts = await this.draftManager.getDrafts();
    const sections = [
      '# Cellar Relay Draft Export',
      '',
      `> Exported: ${new Date().toISOString()} · Drafts: ${drafts.length}`,
      '',
    ];
    for (const d of drafts) {
      sections.push(`## ${d.pinned ? '★ ' : ''}${d.title || 'Untitled'}`);
      sections.push(`- **Form:** \`${d.formId || 'default'}\` · **Saved:** ${d.updatedAt || d.createdAt || 'unknown'}`);
      if (Array.isArray(d.tags) && d.tags.length) {
        sections.push(`- **Tags:** ${d.tags.map(t => `\`#${t}\``).join(' ')}`);
      }
      sections.push('');
      for (const [k, v] of Object.entries(d.fields || {})) {
        sections.push(`**${k}:**`);
        sections.push('');
        sections.push(String(v || ''));
        sections.push('');
      }
      sections.push('---', '');
    }
    return sections.join('\n').trim() + '\n';
  }

  /**
   * Export queue & delivery history as CSV with spreadsheet formula-injection neutralization.
   */
  async exportQueueAsCSV() {
    const items = await this.queueManager.getAll();
    const cell = value => {
      let s = String(value ?? '');
      // Prevent Excel/Sheets formula injection (=, +, -, @, tab, CR)
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const header = ['operation_id', 'idempotency_key', 'form_id', 'priority', 'status', 'retry_count', 'safe_to_retry', 'persistence', 'receipt_id', 'updated_at', 'last_error'].join(',');
    const rows = items.map(item => [
      item.operationId,
      item.idempotencyKey,
      item.formId,
      item.priority || 'normal',
      item.status,
      item.retryCount || 0,
      item.safeToRetry ? 'true' : 'false',
      item.receipt?.persistence || '',
      item.receipt?.receiptId || '',
      item.updatedAt || item.createdAt || '',
      item.lastError || '',
    ].map(cell).join(','));
    return [header, ...rows].join('\n') + '\n';
  }

  /**
   * Export all drafts and queue records inside a password-protected
   * AES-GCM-256 + PBKDF2-SHA256 envelope (.relay-enc.json).
   */
  async exportEncryptedBackup(passphrase) {
    const plaintext = await this.exportAllAsJSON();
    const envelope = await encryptText(plaintext, passphrase);
    return JSON.stringify({
      format: 'cellar-relay-encrypted-backup',
      version: 1,
      exportedAt: new Date().toISOString(),
      notice: 'Encrypted locally with AES-GCM-256 + PBKDF2-SHA256. Passphrase is never stored or transmitted.',
      envelope,
    }, null, 2);
  }

  /**
   * Decrypt and safely import drafts from an encrypted Relay backup file.
   */
  async importEncryptedBackup(rawJson, passphrase, { overwrite = false } = {}) {
    let parsed;
    try {
      parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
    } catch {
      throw new Error('Encrypted backup file is not valid JSON.');
    }
    const envelope = parsed?.format === 'cellar-relay-encrypted-backup' ? parsed.envelope : parsed;
    const decrypted = await decryptText(envelope, passphrase);
    return this.importDraftsFromJSON(decrypted, { overwrite });
  }

  async getStats() {
    const [drafts, queueStats] = await Promise.all([
      this.draftManager.getDrafts(),
      this.queueManager.getStats(),
    ]);
    const tags = new Set();
    let pinnedDrafts = 0;
    let totalVersions = 0;
    let totalWords = 0;
    let oldestDraftAt = null;
    for (const d of drafts) {
      if (d.pinned) pinnedDrafts++;
      if (Array.isArray(d.versions)) totalVersions += d.versions.length;
      if (Array.isArray(d.tags)) d.tags.forEach(t => t && tags.add(String(t).toLowerCase()));
      const text = Object.values(d.fields || {}).filter(v => typeof v === 'string').join(' ').trim();
      if (text) totalWords += text.split(/\s+/).length;
      const ts = d.updatedAt || d.createdAt;
      if (ts && (!oldestDraftAt || Date.parse(ts) < Date.parse(oldestDraftAt))) oldestDraftAt = ts;
    }
    return {
      totalDrafts: drafts.length,
      pinnedDrafts,
      totalVersions,
      totalWords,
      uniqueTags: tags.size,
      oldestDraftAt,
      queue: queueStats,
    };
  }
}
