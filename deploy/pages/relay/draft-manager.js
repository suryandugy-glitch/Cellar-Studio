/**
 * Cellar Relay — Automatic Draft Recovery Manager
 *
 * Debounced local-first draft persistence in IndexedDB for eligible text
 * inputs and textareas. Automatically excludes sensitive fields and never
 * logs keystrokes or sends draft content over the network.
 */

import { STORES } from './indexeddb-adapter.js';
import { classifyField, getFieldKey } from './sensitive-fields.js';
import { generateId } from './idempotency-manager.js';

export const DEFAULT_DRAFT_OPTIONS = Object.freeze({
  debounceMs: 350,
  aggressiveDebounceMs: 120,
  retentionDays: 30,
  maxDrafts: 100,
  maxVersions: 5,
});

export const DRAFT_TEMPLATES = Object.freeze([
  {
    id: 'incident-report',
    label: 'Incident / Field Report',
    formId: 'incident-report',
    tags: ['ops', 'field'],
    title: 'Field Incident Report',
    fields: { body: '# Incident Report\n\n**Location:** \n**Time noticed:** \n**Impact:** \n\n## Details\nDescribe what happened while connectivity was unstable.\n\n## Next steps\n- ' },
  },
  {
    id: 'bug-report',
    label: 'Bug Report',
    formId: 'bug-report',
    tags: ['dev', 'bug'],
    title: 'Bug Report Draft',
    fields: { body: '# Bug Report\n\n## Steps to reproduce\n1. \n2. \n\n## Expected behavior\n\n## Actual behavior\n\n## Network conditions\n' },
  },
  {
    id: 'support-ticket',
    label: 'Support Ticket',
    formId: 'support-ticket',
    tags: ['support'],
    title: 'Support Request',
    fields: { body: '# Support Request\n\n**Account / Reference (no passwords!):** \n**Urgency:** Normal\n\n## Message\n' },
  },
  {
    id: 'study-notes',
    label: 'Study Notes / Essay',
    formId: 'study-notes',
    tags: ['study', 'notes'],
    title: 'Offline Study Notes',
    fields: { body: '# Topic Title\n\n## Key takeaways\n- \n\n## Open questions\n- ' },
  },
  {
    id: 'standup-update',
    label: 'Daily Standup',
    formId: 'standup',
    tags: ['team'],
    title: 'Daily Standup Update',
    fields: { body: '# Daily Update\n\n**Done yesterday:** \n**Doing today:** \n**Blockers:** None\n' },
  },
]);

export class DraftManager {
  constructor(storage, options = {}) {
    this.storage = storage;
    this.options = { ...DEFAULT_DRAFT_OPTIONS, ...options };
    this.badNetworkMode = false;
    this.bindings = new Map();
    this.timers = new Map();
    this.listeners = new Set();
  }

  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  _emit(event) {
    for (const listener of this.listeners) {
      try { listener(event); } catch { /* listener errors must not break persistence */ }
    }
  }

  setBadNetworkMode(enabled) {
    this.badNetworkMode = Boolean(enabled);
  }

  updateOptions(partial = {}) {
    this.options = { ...this.options, ...partial };
  }

  _debounceDelay() {
    return this.badNetworkMode ? this.options.aggressiveDebounceMs : this.options.debounceMs;
  }

  extractFormValues(formElement) {
    const fields = {};
    const excluded = [];
    if (!formElement?.querySelectorAll) return { fields, excluded };
    const elements = formElement.querySelectorAll('input, textarea');
    elements.forEach((el, index) => {
      const verdict = classifyField(el);
      const key = getFieldKey(el, index);
      if (!verdict.eligible) {
        if (verdict.reason !== 'unsupported-tag') {
          excluded.push({ key, reason: verdict.reason });
        }
        return;
      }
      fields[key] = typeof el.value === 'string' ? el.value : '';
    });
    return { fields, excluded };
  }

  _hasContent(fields) {
    if (!fields || typeof fields !== 'object') return false;
    return Object.values(fields).some(val => typeof val === 'string' && val.trim().length > 0);
  }

  _deriveTitle(formId, fields, explicitTitle = '') {
    if (explicitTitle && String(explicitTitle).trim()) return String(explicitTitle).trim().slice(0, 120);
    const candidate = fields?.subject || fields?.title || fields?.name || fields?.message || '';
    const clean = String(candidate).replace(/\s+/g, ' ').trim();
    if (clean) return clean.slice(0, 72);
    return `Draft (${formId})`;
  }

  async saveDraft({ formId, draftId = null, fields, title = '', sourceUrl = '', explicit = false, pinned = undefined, tags = undefined }) {
    const safeFormId = String(formId || 'default');
    const cleanFields = {};
    if (fields && typeof fields === 'object') {
      for (const [k, v] of Object.entries(fields)) {
        if (typeof v === 'string') cleanFields[k] = v;
      }
    }
    const id = draftId || `draft:${safeFormId}`;
    const existing = await this.storage.get(STORES.drafts, id);
    const now = new Date().toISOString();

    if (!explicit && !this._hasContent(cleanFields)) {
      if (existing) {
        await this.storage.delete(STORES.drafts, id);
        this._emit({ type: 'deleted', draftId: id, formId: safeFormId });
      }
      return null;
    }

    const prevVersions = Array.isArray(existing?.versions) ? existing.versions : [];
    const nextVersions = existing && JSON.stringify(existing.fields) !== JSON.stringify(cleanFields)
      ? [
          { at: existing.updatedAt || now, title: existing.title, fields: structuredClone(existing.fields || {}) },
          ...prevVersions,
        ].slice(0, this.options.maxVersions || 5)
      : prevVersions;

    const record = {
      id,
      formId: safeFormId,
      title: this._deriveTitle(safeFormId, cleanFields, title),
      fields: cleanFields,
      charCount: Object.values(cleanFields).reduce((sum, v) => sum + v.length, 0),
      sourceUrl: sourceUrl || (typeof globalThis.location?.pathname === 'string' ? globalThis.location.pathname : ''),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      savedExplicitly: Boolean(explicit || existing?.savedExplicitly),
      pinned: pinned !== undefined ? Boolean(pinned) : Boolean(existing?.pinned),
      tags: Array.isArray(tags)
        ? tags.map(t => String(t).trim().toLowerCase().slice(0, 24)).filter(Boolean).slice(0, 6)
        : (Array.isArray(existing?.tags) ? existing.tags : []),
      versions: nextVersions,
    };

    try {
      await this.storage.put(STORES.drafts, record);
      this._emit({ type: 'saved', draft: record, explicit });
      return record;
    } catch (error) {
      this._emit({ type: 'error', formId: safeFormId, draftId: id, error });
      throw error;
    }
  }

  async createNewDraft({ formId = 'manual-draft', title = '', fields = {} }) {
    const id = generateId('draft');
    return this.saveDraft({ formId, draftId: id, fields, title, explicit: true });
  }

  async getDraft(id) {
    return this.storage.get(STORES.drafts, id);
  }

  async createFromTemplate(templateId) {
    const tpl = DRAFT_TEMPLATES.find(t => t.id === templateId);
    if (!tpl) throw new Error(`Unknown template: ${templateId}`);
    return this.saveDraft({
      formId: tpl.formId,
      draftId: generateId('draft'),
      title: tpl.title,
      fields: structuredClone(tpl.fields),
      tags: [...tpl.tags],
      explicit: true,
    });
  }

  async togglePin(id) {
    const existing = await this.getDraft(id);
    if (!existing) return null;
    return this.saveDraft({
      formId: existing.formId,
      draftId: existing.id,
      title: existing.title,
      fields: existing.fields,
      pinned: !existing.pinned,
      explicit: true,
    });
  }

  async getDrafts(formId = null) {
    const all = await this.storage.getAll(STORES.drafts);
    const filtered = formId ? all.filter(d => d.formId === formId) : all;
    return filtered.sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      return Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0);
    });
  }

  async deleteDraft(id) {
    await this.storage.delete(STORES.drafts, id);
    this._emit({ type: 'deleted', draftId: id });
  }

  async restoreVersion(id, versionIndex = 0) {
    const existing = await this.getDraft(id);
    if (!existing || !Array.isArray(existing.versions) || !existing.versions[versionIndex]) {
      return null;
    }
    const target = existing.versions[versionIndex];
    return this.saveDraft({
      formId: existing.formId,
      draftId: existing.id,
      title: target.title || existing.title,
      fields: structuredClone(target.fields || {}),
      explicit: true,
    });
  }

  async clearFormDraft(formId, draftId = null) {
    const id = draftId || `draft:${formId}`;
    await this.deleteDraft(id);
  }

  async pruneExpired(now = Date.now()) {
    const retentionMs = Math.max(1, Number(this.options.retentionDays) || 30) * 86400000;
    const all = await this.getDrafts();
    let removed = 0;
    for (let i = 0; i < all.length; i++) {
      const draft = all[i];
      const age = now - Date.parse(draft.updatedAt || draft.createdAt || 0);
      if (age > retentionMs || i >= this.options.maxDrafts) {
        await this.storage.delete(STORES.drafts, draft.id);
        removed++;
      }
    }
    if (removed > 0) this._emit({ type: 'pruned', removed });
    return removed;
  }

  restoreIntoForm(formElement, draft) {
    if (!formElement || !draft?.fields) return { restoredCount: 0, skippedCount: 0 };
    let restoredCount = 0;
    let skippedCount = 0;
    const elements = formElement.querySelectorAll('input, textarea');
    elements.forEach((el, index) => {
      const key = getFieldKey(el, index);
      if (!Object.prototype.hasOwnProperty.call(draft.fields, key)) return;
      if (!classifyField(el).eligible) {
        skippedCount++;
        return;
      }
      el.value = draft.fields[key];
      if (typeof Event === 'function') {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      restoredCount++;
    });
    this._emit({ type: 'restored', draftId: draft.id, formId: draft.formId, restoredCount });
    return { restoredCount, skippedCount };
  }

  attachForm(formId, formElement, { autoRestore = true, draftId = null, onSaved = null, onRestored = null, onExcluded = null } = {}) {
    if (!formElement) return null;
    this.detachForm(formId);

    const targetDraftId = draftId || `draft:${formId}`;
    const { excluded } = this.extractFormValues(formElement);
    if (onExcluded) onExcluded(excluded);

    const flushSave = async (explicit = false) => {
      const existingTimer = this.timers.get(formId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        this.timers.delete(formId);
      }
      const { fields } = this.extractFormValues(formElement);
      try {
        const saved = await this.saveDraft({ formId, draftId: targetDraftId, fields, explicit });
        if (onSaved) onSaved(saved);
        return saved;
      } catch (error) {
        if (onSaved) onSaved(null, error);
        return null;
      }
    };

    const scheduleSave = () => {
      const existingTimer = this.timers.get(formId);
      if (existingTimer) clearTimeout(existingTimer);
      const timer = setTimeout(() => { flushSave(false); }, this._debounceDelay());
      this.timers.set(formId, timer);
    };

    const handleVisibility = () => {
      if (globalThis.document?.visibilityState === 'hidden') flushSave(false);
    };
    const handlePageHide = () => { flushSave(false); };

    formElement.addEventListener('input', scheduleSave);
    formElement.addEventListener('change', scheduleSave);
    if (typeof globalThis.document?.addEventListener === 'function') {
      globalThis.document.addEventListener('visibilitychange', handleVisibility);
    }
    if (typeof globalThis.window?.addEventListener === 'function') {
      globalThis.window.addEventListener('pagehide', handlePageHide);
    }

    this.bindings.set(formId, {
      formElement,
      targetDraftId,
      scheduleSave,
      flushSave,
      handleVisibility,
      handlePageHide,
    });

    if (autoRestore) {
      this.getDraft(targetDraftId).then(draft => {
        if (!draft) return;
        const { fields: currentFields } = this.extractFormValues(formElement);
        if (!this._hasContent(currentFields) && this._hasContent(draft.fields)) {
          const result = this.restoreIntoForm(formElement, draft);
          if (onRestored) onRestored(draft, result);
        } else if (onRestored && this._hasContent(draft.fields)) {
          onRestored(draft, { restoredCount: 0, skippedCount: 0, pendingOffer: true });
        }
      }).catch(() => {});
    }

    return {
      flush: (explicit = true) => flushSave(explicit),
      detach: () => this.detachForm(formId),
      excludedFields: excluded,
    };
  }

  detachForm(formId) {
    const binding = this.bindings.get(formId);
    if (!binding) return;
    const timer = this.timers.get(formId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(formId);
    }
    binding.formElement.removeEventListener('input', binding.scheduleSave);
    binding.formElement.removeEventListener('change', binding.scheduleSave);
    if (typeof globalThis.document?.removeEventListener === 'function') {
      globalThis.document.removeEventListener('visibilitychange', binding.handleVisibility);
    }
    if (typeof globalThis.window?.removeEventListener === 'function') {
      globalThis.window.removeEventListener('pagehide', binding.handlePageHide);
    }
    this.bindings.delete(formId);
  }

  exportDraftAsText(draft) {
    const lines = [
      `Cellar Relay Draft Export`,
      `Title: ${draft.title || 'Untitled'}`,
      `Form ID: ${draft.formId || 'default'}`,
      `Last saved: ${draft.updatedAt || draft.createdAt || 'unknown'}`,
      `---`,
    ];
    for (const [key, value] of Object.entries(draft.fields || {})) {
      lines.push(`[${key}]`);
      lines.push(value || '');
      lines.push('');
    }
    return lines.join('\n').trim() + '\n';
  }

  destroy() {
    for (const formId of Array.from(this.bindings.keys())) {
      this.detachForm(formId);
    }
    this.listeners.clear();
  }
}
