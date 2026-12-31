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
import { suggestTags } from './relay-ai.js';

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

  async saveDraft({ formId, draftId = null, fields, title = '', sourceUrl = '', explicit = false, pinned = undefined, tags = undefined, archived = undefined }) {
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
      archived: archived !== undefined ? Boolean(archived) : Boolean(existing?.archived),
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

  async duplicateDraft(id) {
    const existing = await this.getDraft(id);
    if (!existing) return null;
    const baseTitle = String(existing.title || `Draft (${existing.formId})`).replace(/\s*\(Copy\)$/i, '');
    return this.saveDraft({
      formId: existing.formId,
      draftId: generateId('draft'),
      title: `${baseTitle} (Copy)`.slice(0, 120),
      fields: structuredClone(existing.fields || {}),
      pinned: false,
      tags: Array.isArray(existing.tags) ? [...existing.tags] : [],
      explicit: true,
    });
  }

  async updateTags(id, tags) {
    const existing = await this.getDraft(id);
    if (!existing) return null;
    const list = Array.isArray(tags)
      ? tags
      : String(tags || '').split(/[,\s]+/).map(t => t.replace(/^#/, ''));
    return this.saveDraft({
      formId: existing.formId,
      draftId: existing.id,
      title: existing.title,
      fields: existing.fields,
      tags: list,
      explicit: true,
    });
  }

  async getAllTags() {
    const all = await this.getDrafts();
    const set = new Set();
    for (const draft of all) {
      if (Array.isArray(draft.tags)) {
        for (const tag of draft.tags) {
          if (tag) set.add(String(tag).toLowerCase());
        }
      }
    }
    return Array.from(set).sort();
  }

  async filterDrafts({ query = '', tag = '', pinnedOnly = false, archivedOnly = false, includeArchived = false } = {}) {
    const all = await this.getDrafts();
    const term = String(query || '').trim().toLowerCase();
    const normalizedTag = String(tag || '').trim().toLowerCase().replace(/^#/, '');
    return all.filter(draft => {
      if (archivedOnly && !draft.archived) return false;
      if (!archivedOnly && !includeArchived && draft.archived) return false;
      if (pinnedOnly && !draft.pinned) return false;
      if (normalizedTag && !(Array.isArray(draft.tags) && draft.tags.includes(normalizedTag))) return false;
      if (!term) return true;
      const haystack = [
        draft.title,
        draft.formId,
        ...(Array.isArray(draft.tags) ? draft.tags : []),
        ...Object.values(draft.fields || {}),
      ];
      return haystack.some(v => typeof v === 'string' && v.toLowerCase().includes(term));
    });
  }

  async getVersionDiff(id, versionIndex = 0) {
    const existing = await this.getDraft(id);
    if (!existing || !Array.isArray(existing.versions) || !existing.versions[versionIndex]) {
      return null;
    }
    const target = existing.versions[versionIndex];
    const toText = fields => Object.entries(fields || {})
      .map(([k, v]) => (Object.keys(fields || {}).length > 1 ? `[${k}] ${v}` : String(v ?? '')))
      .join('\n');
    const oldLines = toText(target.fields).split('\n');
    const newLines = toText(existing.fields).split('\n');

    const lines = [];
    let added = 0;
    let removed = 0;
    let unchanged = 0;

    // Exact LCS diff for normal drafts (<= 400 lines per side); O(n) multiset diff for huge drafts.
    if (oldLines.length <= 400 && newLines.length <= 400) {
      const m = oldLines.length;
      const n = newLines.length;
      const stride = n + 1;
      const dp = new Uint16Array((m + 1) * stride);
      for (let i = m - 1; i >= 0; i--) {
        const row = i * stride;
        const nextRow = (i + 1) * stride;
        const a = oldLines[i];
        for (let j = n - 1; j >= 0; j--) {
          dp[row + j] = a === newLines[j]
            ? dp[nextRow + j + 1] + 1
            : Math.max(dp[nextRow + j], dp[row + j + 1]);
        }
      }
      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (oldLines[i] === newLines[j]) {
          lines.push({ type: 'same', text: oldLines[i] });
          unchanged++;
          i++;
          j++;
        } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
          lines.push({ type: 'removed', text: oldLines[i] });
          removed++;
          i++;
        } else {
          lines.push({ type: 'added', text: newLines[j] });
          added++;
          j++;
        }
      }
      while (i < m) { lines.push({ type: 'removed', text: oldLines[i++] }); removed++; }
      while (j < n) { lines.push({ type: 'added', text: newLines[j++] }); added++; }
    } else {
      // O(n + m) exact multiset diff (avoids quadratic filter scans on large drafts).
      const oldCounts = new Map();
      const newCounts = new Map();
      for (const l of oldLines) oldCounts.set(l, (oldCounts.get(l) || 0) + 1);
      for (const l of newLines) newCounts.set(l, (newCounts.get(l) || 0) + 1);

      const commonBudget = new Map();
      for (const [l, count] of oldCounts.entries()) {
        const matched = Math.min(count, newCounts.get(l) || 0);
        if (matched > 0) commonBudget.set(l, matched);
      }

      const oldCommonLeft = new Map(commonBudget);
      for (const l of oldLines) {
        const left = oldCommonLeft.get(l) || 0;
        if (left > 0) {
          oldCommonLeft.set(l, left - 1);
        } else {
          lines.push({ type: 'removed', text: l });
          removed++;
        }
      }
      const newCommonLeft = new Map(commonBudget);
      for (const l of newLines) {
        const left = newCommonLeft.get(l) || 0;
        if (left > 0) {
          newCommonLeft.set(l, left - 1);
          lines.push({ type: 'same', text: l });
          unchanged++;
        } else {
          lines.push({ type: 'added', text: l });
          added++;
        }
      }
    }

    return {
      versionIndex,
      versionAt: target.at || null,
      versionTitle: target.title || existing.title,
      added,
      removed,
      unchanged,
      lines,
    };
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
    const toDelete = [];
    let nonPinnedCount = 0;
    for (const draft of all) {
      // Never auto-prune explicitly pinned drafts.
      if (draft.pinned) continue;
      nonPinnedCount++;
      const age = now - Date.parse(draft.updatedAt || draft.createdAt || 0);
      if (age > retentionMs || nonPinnedCount > this.options.maxDrafts) {
        toDelete.push(draft.id);
      }
    }
    if (toDelete.length > 0) {
      if (typeof this.storage.deleteMany === 'function') {
        await this.storage.deleteMany(STORES.drafts, toDelete);
      } else {
        for (const id of toDelete) await this.storage.delete(STORES.drafts, id);
      }
      this._emit({ type: 'pruned', removed: toDelete.length });
    }
    return toDelete.length;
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
      }).catch(() => { });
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

  exportDraftAsMarkdown(draft) {
    const tags = Array.isArray(draft.tags) ? draft.tags : [];
    const lines = [
      '---',
      `title: ${JSON.stringify(draft.title || 'Untitled')}`,
      `formId: ${JSON.stringify(draft.formId || 'default')}`,
      `pinned: ${Boolean(draft.pinned)}`,
      `tags: [${tags.map(t => JSON.stringify(t)).join(', ')}]`,
      `updatedAt: ${JSON.stringify(draft.updatedAt || draft.createdAt || '')}`,
      '---',
      '',
      `# ${draft.title || 'Untitled'}`,
      '',
    ];
    for (const [key, value] of Object.entries(draft.fields || {})) {
      if (Object.keys(draft.fields || {}).length > 1) lines.push(`## ${key}`, '');
      lines.push(String(value || ''), '');
    }
    return lines.join('\n').trim() + '\n';
  }

  async autoTagDraft(id) {
    const existing = await this.getDraft(id);
    if (!existing) return null;
    const text = [existing.title || '', ...Object.values(existing.fields || {})].join('\n');
    const suggested = suggestTags(text, 4);
    const merged = Array.from(new Set([...(Array.isArray(existing.tags) ? existing.tags : []), ...suggested])).slice(0, 6);
    const saved = await this.updateTags(id, merged);
    return { draft: saved, addedTags: suggested.filter(t => !(existing.tags || []).includes(t)) };
  }

  async bulkDelete(ids = []) {
    let removed = 0;
    for (const id of ids) {
      const existing = await this.getDraft(id);
      if (!existing) continue;
      await this.storage.delete(STORES.drafts, id);
      removed++;
    }
    if (removed > 0) this._emit({ type: 'bulk-deleted', removed });
    return removed;
  }

  async bulkPin(ids = [], pinned = true) {
    let updated = 0;
    for (const id of ids) {
      const existing = await this.getDraft(id);
      if (!existing) continue;
      await this.saveDraft({
        formId: existing.formId,
        draftId: existing.id,
        title: existing.title,
        fields: existing.fields,
        pinned: Boolean(pinned),
        explicit: true,
      });
      updated++;
    }
    return updated;
  }

  async mergeDrafts(targetId, sourceIds = []) {
    const target = await this.getDraft(targetId);
    if (!target) return null;
    const sections = [Object.values(target.fields || {}).filter(Boolean).join('\n\n')].filter(Boolean);
    const mergedTags = new Set(Array.isArray(target.tags) ? target.tags : []);
    let mergedCount = 0;
    for (const srcId of sourceIds) {
      if (srcId === targetId) continue;
      const src = await this.getDraft(srcId);
      if (!src) continue;
      const body = Object.values(src.fields || {}).filter(Boolean).join('\n\n');
      sections.push(`## ${src.title || src.formId}\n\n${body}`);
      if (Array.isArray(src.tags)) src.tags.forEach(t => mergedTags.add(t));
      mergedCount++;
    }
    if (!mergedCount) return target;
    return this.saveDraft({
      formId: target.formId,
      draftId: target.id,
      title: target.title,
      fields: { body: sections.join('\n\n---\n\n') },
      tags: Array.from(mergedTags).slice(0, 6),
      explicit: true,
    });
  }

  async archiveDraft(id, archived = true) {
    const existing = await this.getDraft(id);
    if (!existing) return null;
    return this.saveDraft({
      formId: existing.formId,
      draftId: existing.id,
      title: existing.title,
      fields: existing.fields,
      pinned: archived ? false : existing.pinned,
      archived: Boolean(archived),
      explicit: true,
    });
  }

  async unarchiveDraft(id) {
    return this.archiveDraft(id, false);
  }

  async findAndReplace(id, search, replacement = '', { caseSensitive = false, replaceAll = true } = {}) {
    const existing = await this.getDraft(id);
    if (!existing) return null;
    const needle = String(search ?? '');
    if (!needle) return { draft: existing, count: 0 };
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const flags = `${replaceAll ? 'g' : ''}${caseSensitive ? '' : 'i'}`;
    const regex = new RegExp(escaped, flags);
    let count = 0;
    const updatedFields = {};
    for (const [key, val] of Object.entries(existing.fields || {})) {
      const str = String(val ?? '');
      updatedFields[key] = str.replace(regex, () => {
        count++;
        return String(replacement ?? '');
      });
    }
    if (!count) return { draft: existing, count: 0 };
    const saved = await this.saveDraft({
      formId: existing.formId,
      draftId: existing.id,
      title: existing.title,
      fields: updatedFields,
      explicit: true,
    });
    return { draft: saved, count };
  }

  getDraftWordCount(draft) {
    const text = Object.values(draft?.fields || {}).filter(v => typeof v === 'string').join(' ').trim();
    const words = text ? text.split(/\s+/).length : 0;
    return {
      words,
      chars: text.length,
      readingMinutes: words === 0 ? 0 : Math.max(1, Math.ceil(words / 200)),
    };
  }

  async renameDraft(id, newTitle) {
    const existing = await this.getDraft(id);
    if (!existing) return null;
    const clean = String(newTitle || '').trim().slice(0, 120);
    if (!clean) throw new Error('Draft title cannot be empty.');
    return this.saveDraft({
      formId: existing.formId,
      draftId: existing.id,
      title: clean,
      fields: existing.fields,
      explicit: true,
    });
  }

  exportDraftAsJSON(draft) {
    return JSON.stringify({
      exportedAt: new Date().toISOString(),
      product: 'Cellar Relay',
      version: 1,
      drafts: [draft],
    }, null, 2);
  }

  async cleanupWhitespace(id) {
    const existing = await this.getDraft(id);
    if (!existing) return null;
    let changed = false;
    const cleaned = {};
    for (const [key, val] of Object.entries(existing.fields || {})) {
      const orig = String(val ?? '');
      const tidy = orig
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+$/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (tidy !== orig) changed = true;
      cleaned[key] = tidy;
    }
    if (!changed) return { draft: existing, changed: false };
    const saved = await this.saveDraft({
      formId: existing.formId,
      draftId: existing.id,
      title: existing.title,
      fields: cleaned,
      explicit: true,
    });
    return { draft: saved, changed: true };
  }

  async getStorageBreakdown() {
    const drafts = await this.getDrafts();
    const enc = new TextEncoder();
    const items = drafts.map(d => {
      const bytes = enc.encode(JSON.stringify(d)).length;
      return {
        id: d.id,
        title: d.title || d.formId,
        formId: d.formId,
        bytes,
        versions: Array.isArray(d.versions) ? d.versions.length : 0,
        archived: Boolean(d.archived),
      };
    }).sort((a, b) => b.bytes - a.bytes);
    const totalBytes = items.reduce((sum, i) => sum + i.bytes, 0);
    return { totalDrafts: items.length, totalBytes, items };
  }

  destroy() {
    for (const formId of Array.from(this.bindings.keys())) {
      this.detachForm(formId);
    }
    this.listeners.clear();
  }
}
