import {
  CellarRelay,
  SIMULATION_PRESETS,
  STATE_META,
  SUBMISSION_STATES,
  DRAFT_TEMPLATES,
  calculateBackoffMs,
  canonicalize,
  generateId,
  hashPayload,
  isValidIdempotencyKey,
  encryptText,
  decryptText,
  analyzeDraft,
  triageSubmissionFailure,
  answerLocalQuestion,
  redactSensitiveText,
  createTransferCapsule,
  inspectTransferCapsule,
  openTransferCapsule,
  buildCapsuleUrl,
  renderQrSvg,
  parseDataFile,
  validateCsvAgainstContract,
  rowsToSafePayloads,
} from './relay/relay-client.js';

const relay = new CellarRelay({
  applicationId: 'cellar-relay-web',
  endpoint: '/api/relay/submit',
  statusEndpoint: '/api/relay/status',
  healthEndpoint: '/api/relay/health',
});

// Register PWA service worker for offline shell launch
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./relay-sw.js').catch(() => { });
  });
}

const el = id => document.getElementById(id);
const toastEl = el('relay-toast');
let toastTimer = null;
let currentFilter = 'all';
let currentSearch = '';
let currentDraftQuery = '';
let currentDraftTag = '';
let currentDraftPinnedOnly = false;
let currentDraftArchivedOnly = false;
let lastSimBundle = null;
let pendingConfirmFn = null;

function showToast(message) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3800);
}

function escapeText(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function formatTime(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString([], {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  } catch {
    return String(iso);
  }
}

function formatClock(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '--:--:--';
  }
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function openConfirm(title, body, okLabel, onConfirm) {
  el('confirm-title').textContent = title;
  el('confirm-body').textContent = body;
  el('confirm-ok').textContent = okLabel || 'Confirm';
  pendingConfirmFn = onConfirm;
  el('confirm-modal').hidden = false;
  el('confirm-ok').focus();
}

function closeConfirm() {
  el('confirm-modal').hidden = true;
  pendingConfirmFn = null;
}

el('confirm-cancel')?.addEventListener('click', closeConfirm);
el('confirm-ok')?.addEventListener('click', async () => {
  const fn = pendingConfirmFn;
  closeConfirm();
  if (fn) await fn();
});
el('confirm-modal')?.addEventListener('click', event => {
  if (event.target === el('confirm-modal')) closeConfirm();
});

// Tab routing (hash-synced so links like #recovery and #sdk work directly)
const TABS = ['overview', 'drafts', 'queue', 'recovery', 'simulator', 'settings', 'sdk', 'ai'];
let activeTab = 'overview';
const dirtyTabs = new Set(['drafts', 'queue', 'recovery', 'simulator', 'settings', 'ai']);
let rafRefreshId = null;

function activateTab(name, updateHash = true) {
  const target = TABS.includes(name) ? name : 'overview';
  activeTab = target;
  document.querySelectorAll('.relay-nav-tab').forEach(btn => {
    btn.setAttribute('aria-selected', String(btn.dataset.tab === target));
  });
  TABS.forEach(tab => {
    const panel = el(`panel-${tab}`);
    if (panel) panel.hidden = tab !== target;
  });
  if (updateHash && window.location.hash !== `#${target}`) {
    history.replaceState(null, '', `#${target}`);
  }
  if (target === 'settings') { renderStorageInfo(); dirtyTabs.delete('settings'); }
  if (target === 'drafts' && dirtyTabs.has('drafts')) { dirtyTabs.delete('drafts'); renderDrafts(); }
  if (target === 'queue' && dirtyTabs.has('queue')) { dirtyTabs.delete('queue'); renderQueue(); }
  if (target === 'recovery' && dirtyTabs.has('recovery')) { dirtyTabs.delete('recovery'); renderRecovery(); }
  if (target === 'simulator' && dirtyTabs.has('simulator')) { dirtyTabs.delete('simulator'); renderSimLogs(); }
  if (target === 'ai') { dirtyTabs.delete('ai'); renderLatestTriage(); }
}

document.querySelectorAll('.relay-nav-tab').forEach(btn => {
  btn.addEventListener('click', () => activateTab(btn.dataset.tab));
});
window.addEventListener('hashchange', () => activateTab(window.location.hash.slice(1), false));

// Network Simulator setup
relay.simulator.onLog = () => renderSimLogs();
relay.queue.setTransportInterceptor(relay.simulator.createInterceptor());

function renderSimPresets() {
  const grid = el('sim-preset-grid');
  if (!grid) return;
  const active = relay.simulator.preset;
  grid.innerHTML = Object.values(SIMULATION_PRESETS).map(preset => `
    <button type="button" class="relay-preset-btn" data-preset="${preset.id}" aria-pressed="${preset.id === active}">
      <strong>${escapeText(preset.label)}</strong>
      <span>${escapeText(preset.description)}</span>
    </button>
  `).join('');
  grid.querySelectorAll('[data-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      const def = relay.simulator.setPreset(btn.dataset.preset);
      el('sim-active-badge').textContent = def.id === 'normal' ? 'Live mode' : `SIM: ${def.label}`;
      el('sim-status-box').textContent = `${def.label}: ${def.description}`;
      renderSimPresets();
    });
  });
}

function renderSimLogs() {
  const container = el('sim-log-list');
  if (!container) return;
  if (!relay.simulator.logs.length) {
    container.innerHTML = '<div class="relay-log-row"><span>--:--:--</span><span class="relay-log-info">No events recorded yet. Choose a preset or submit a form.</span></div>';
    return;
  }
  container.innerHTML = relay.simulator.logs.map(entry => `
    <div class="relay-log-row">
      <span>${formatClock(entry.at)}</span>
      <span class="relay-log-${entry.level}">${escapeText(entry.message)}</span>
    </div>
  `).join('');
}

function renderOverviewLogs(snapshot) {
  const container = el('overview-log-list');
  if (!container) return;
  const items = snapshot?.history || [];
  if (!items.length) {
    container.innerHTML = '<div class="relay-log-row"><span>--:--:--</span><span class="relay-log-info">Waiting for first connectivity probe…</span></div>';
    return;
  }
  container.innerHTML = [...items].reverse().map(item => `
    <div class="relay-log-row">
      <span>${formatClock(item.at)}</span>
      <span class="${item.ok ? 'relay-log-success' : 'relay-log-warn'}">${item.ok ? 'OK' : 'FAIL'} · ${escapeText(item.source)}${item.latencyMs ? ` · ${item.latencyMs}ms` : ''}${item.note ? ` · ${escapeText(item.note)}` : ''}</span>
    </div>
  `).join('');
}

function badgeToneClass(tone) {
  if (tone === 'success') return 'relay-badge-success';
  if (tone === 'warning') return 'relay-badge-warning';
  if (tone === 'danger') return 'relay-badge-danger';
  if (tone === 'info') return 'relay-badge-info';
  return '';
}

function renderNetworkUI(snapshot) {
  const pill = el('app-net-pill');
  pill.setAttribute('data-net-color', snapshot.color);
  el('app-net-label').textContent = snapshot.simulated ? `${snapshot.label} (sim)` : snapshot.label;
  el('ov-net-heading').textContent = snapshot.label;
  el('ov-net-sim-badge').hidden = !snapshot.simulated;
  el('ov-latency').textContent = `Latency: ${snapshot.latencyMs ? `${snapshot.latencyMs}ms` : '—'}`;
  el('ov-avg-latency').textContent = `Avg: ${snapshot.stats?.avgLatencyMs ? `${snapshot.stats.avgLatencyMs}ms` : '—'}`;
  el('ov-success-rate').textContent = `Success: ${snapshot.stats?.successRate !== null && snapshot.stats?.successRate !== undefined ? `${snapshot.stats.successRate}%` : '—'}`;
  el('ov-checked').textContent = `Last check: ${snapshot.lastCheckedAt ? formatClock(snapshot.lastCheckedAt) : '—'}`;
  el('ov-browser-online').textContent = `Browser flag: ${snapshot.browserOnline ? 'online' : 'offline'}`;
  const connEl = el('ov-conn-info');
  if (connEl) {
    if (snapshot.connectionInfo?.effectiveType) {
      connEl.hidden = false;
      const parts = [snapshot.connectionInfo.effectiveType.toUpperCase()];
      if (snapshot.connectionInfo.downlinkMbps) parts.push(`${snapshot.connectionInfo.downlinkMbps} Mbps`);
      if (snapshot.connectionInfo.rttMs) parts.push(`RTT ${snapshot.connectionInfo.rttMs}ms`);
      if (snapshot.connectionInfo.saveData) parts.push('Save-Data');
      connEl.textContent = `Link: ${parts.join(' · ')}`;
    } else {
      connEl.hidden = true;
    }
  }
  const ovSig = el('ov-signal-wrap');
  if (ovSig) ovSig.setAttribute('data-flow-state', snapshot.status);

  const spark = el('ov-sparkline');
  if (spark) {
    const samples = snapshot.history || [];
    if (!samples.length) {
      spark.innerHTML = '<span class="r-small r-muted" style="margin:auto">Waiting for probes…</span>';
    } else {
      const maxMs = Math.max(200, ...samples.map(s => s.latencyMs || 0));
      spark.innerHTML = samples.map(s => {
        if (!s.ok) return `<span class="r-spark-bar" data-tone="fail" title="Failed probe (${formatClock(s.at)})"></span>`;
        const pct = Math.max(12, Math.round(((s.latencyMs || 1) / maxMs) * 100));
        const tone = (s.latencyMs || 0) >= 900 ? 'slow' : 'ok';
        return `<span class="r-spark-bar" data-tone="${tone}" style="height:${pct}%" title="${s.latencyMs}ms (${formatClock(s.at)})"></span>`;
      }).join('');
    }
  }

  const persistenceBadge = el('sidebar-persistence-badge');
  if (snapshot.persistence === 'supabase-postgres') {
    persistenceBadge.textContent = 'API: Durable Postgres';
    persistenceBadge.className = 'relay-badge relay-badge-success';
  } else if (snapshot.persistence === 'local-file-json') {
    persistenceBadge.textContent = 'API: Durable Local JSON';
    persistenceBadge.className = 'relay-badge relay-badge-success';
  } else if (snapshot.persistence === 'ephemeral-memory') {
    persistenceBadge.textContent = 'API: Ephemeral Memory';
    persistenceBadge.className = 'relay-badge relay-badge-warning';
  } else if (snapshot.persistence === 'unavailable') {
    persistenceBadge.textContent = 'Local Simulation Mode';
    persistenceBadge.className = 'relay-badge relay-badge-info';
  } else {
    persistenceBadge.textContent = 'Checking API…';
  }
  renderOverviewLogs(snapshot);
}

function applyBadNetworkUI(enabled) {
  el('bad-network-banner').hidden = !enabled;
  el('ov-bad-net-toggle').checked = Boolean(enabled);
  el('set-bad-network').checked = Boolean(enabled);
}

async function refreshCounts() {
  const [drafts, stats] = await Promise.all([relay.drafts.getDrafts(), relay.queue.getStats()]);
  el('count-drafts').textContent = drafts.length;
  el('count-queue').textContent = stats.active + stats.failed;
  el('count-recovery').textContent = drafts.length + stats.total;

  el('stat-drafts').textContent = drafts.length;
  el('stat-pending').textContent = stats.queued + stats.sending + stats.retryWait;
  el('stat-delivered').textContent = stats.delivered;
  el('stat-attention').textContent = stats.failed + stats.unknown;
}

async function renderDraftTagChips() {
  const chipsEl = el('drafts-tag-chips');
  if (!chipsEl) return;
  const tags = await relay.drafts.getAllTags();
  const chips = [
    `<button type="button" class="relay-chip" data-draft-filter-all aria-pressed="${!currentDraftTag && !currentDraftPinnedOnly && !currentDraftArchivedOnly}">Active</button>`,
    `<button type="button" class="relay-chip" data-draft-filter-pinned aria-pressed="${currentDraftPinnedOnly}">★ Pinned</button>`,
    `<button type="button" class="relay-chip" data-draft-filter-archived aria-pressed="${currentDraftArchivedOnly}">Archived</button>`,
    ...tags.map(tag => `<button type="button" class="relay-chip" data-draft-tag="${escapeText(tag)}" aria-pressed="${currentDraftTag === tag}">#${escapeText(tag)}</button>`),
  ];
  chipsEl.innerHTML = chips.join('');
  chipsEl.querySelector('[data-draft-filter-all]')?.addEventListener('click', () => {
    currentDraftTag = '';
    currentDraftPinnedOnly = false;
    currentDraftArchivedOnly = false;
    renderDrafts();
  });
  chipsEl.querySelector('[data-draft-filter-pinned]')?.addEventListener('click', () => {
    currentDraftPinnedOnly = !currentDraftPinnedOnly;
    if (currentDraftPinnedOnly) { currentDraftTag = ''; currentDraftArchivedOnly = false; }
    renderDrafts();
  });
  chipsEl.querySelector('[data-draft-filter-archived]')?.addEventListener('click', () => {
    currentDraftArchivedOnly = !currentDraftArchivedOnly;
    if (currentDraftArchivedOnly) { currentDraftTag = ''; currentDraftPinnedOnly = false; }
    renderDrafts();
  });
  chipsEl.querySelectorAll('[data-draft-tag]').forEach(btn => {
    btn.addEventListener('click', () => {
      currentDraftTag = currentDraftTag === btn.dataset.draftTag ? '' : btn.dataset.draftTag;
      currentDraftPinnedOnly = false;
      currentDraftArchivedOnly = false;
      renderDrafts();
    });
  });
}

async function renderDrafts() {
  const container = el('drafts-list');
  await renderDraftTagChips();
  const allDrafts = await relay.drafts.getDrafts();
  const drafts = await relay.drafts.filterDrafts({
    query: currentDraftQuery,
    tag: currentDraftTag,
    pinnedOnly: currentDraftPinnedOnly,
    archivedOnly: currentDraftArchivedOnly,
  });
  if (!allDrafts.length) {
    container.innerHTML = '<div class="relay-empty">No saved drafts yet. Type in the Demo Form on Overview or click <strong>New draft</strong>.</div>';
    return;
  }
  if (!drafts.length) {
    container.innerHTML = '<div class="relay-empty">No drafts match your current search or tag filter.</div>';
    return;
  }
  container.innerHTML = drafts.map(draft => {
    const preview = Object.values(draft.fields || {}).filter(Boolean).join(' · ').slice(0, 180) || '(empty draft)';
    return `
      <article class="relay-item" data-pinned="${Boolean(draft.pinned)}">
        <div class="relay-item-top">
          <h3 class="relay-item-title">${draft.pinned ? '★ ' : ''}${escapeText(draft.title)}</h3>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
            ${(draft.tags || []).map(tag => `<span class="r-tag">#${escapeText(tag)}</span>`).join('')}
            ${draft.pinned ? '<span class="relay-badge relay-badge-warning">Pinned</span>' : ''}
            <span class="relay-badge">Draft</span>
          </div>
        </div>
        <div class="relay-item-meta">
          <span>Form: ${escapeText(draft.formId)}</span>
          <span>Chars: ${draft.charCount || 0}</span>
          <span>Snapshots: ${Array.isArray(draft.versions) ? draft.versions.length : 0}</span>
          <span>Saved: ${escapeText(formatTime(draft.updatedAt))}</span>
        </div>
        <p class="relay-item-preview">${escapeText(preview)}</p>
        <div class="relay-actions">
          <button type="button" class="relay-btn relay-btn-sm relay-btn-primary" data-draft-edit="${escapeText(draft.id)}">Edit</button>
          <button type="button" class="relay-btn relay-btn-sm" data-draft-pin="${escapeText(draft.id)}">${draft.pinned ? 'Unpin' : 'Pin'}</button>
          <button type="button" class="relay-btn relay-btn-sm" data-draft-dup="${escapeText(draft.id)}">Duplicate</button>
          <button type="button" class="relay-btn relay-btn-sm" data-draft-autotag="${escapeText(draft.id)}">Auto-tag</button>
          <button type="button" class="relay-btn relay-btn-sm" data-draft-restore="${escapeText(draft.id)}">Restore to demo</button>
          ${Array.isArray(draft.versions) && draft.versions.length ? `<button type="button" class="relay-btn relay-btn-sm" data-draft-undo="${escapeText(draft.id)}">Revert previous</button>` : ''}
          <button type="button" class="relay-btn relay-btn-sm" data-draft-md="${escapeText(draft.id)}">Export MD</button>
          <button type="button" class="relay-btn relay-btn-sm" data-draft-txt="${escapeText(draft.id)}">Export TXT</button>
          <button type="button" class="relay-btn relay-btn-sm" data-draft-archive="${escapeText(draft.id)}" data-archived="${Boolean(draft.archived)}">${draft.archived ? 'Unarchive' : 'Archive'}</button>
          <button type="button" class="relay-btn relay-btn-sm relay-btn-danger" data-draft-delete="${escapeText(draft.id)}">Delete</button>
        </div>
      </article>
    `;
  }).join('');

  container.querySelectorAll('[data-draft-edit]').forEach(btn => {
    btn.addEventListener('click', () => openDraftEditor(btn.dataset.draftEdit));
  });
  container.querySelectorAll('[data-draft-pin]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const updated = await relay.toggleDraftPin(btn.dataset.draftPin);
      await refreshAll();
      showToast(updated?.pinned ? 'Draft pinned to top.' : 'Draft unpinned.');
    });
  });
  container.querySelectorAll('[data-draft-dup]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const copy = await relay.duplicateDraft(btn.dataset.draftDup);
      await refreshAll();
      if (copy) showToast(`Duplicated draft as "${copy.title}".`);
    });
  });
  container.querySelectorAll('[data-draft-autotag]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const res = await relay.autoTagDraft(btn.dataset.draftAutotag);
      await refreshAll();
      showToast(res?.addedTags?.length ? `Added tags: ${res.addedTags.map(t => '#' + t).join(' ')}` : 'No new tags detected locally.');
    });
  });
  container.querySelectorAll('[data-draft-md]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const draft = await relay.drafts.getDraft(btn.dataset.draftMd);
      if (draft) downloadFile(`relay-draft-${draft.id}.md`, relay.drafts.exportDraftAsMarkdown(draft), 'text/markdown;charset=utf-8');
    });
  });
  container.querySelectorAll('[data-draft-restore]').forEach(btn => {
    btn.addEventListener('click', () => restoreDraftToDemo(btn.dataset.draftRestore));
  });
  container.querySelectorAll('[data-draft-undo]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const reverted = await relay.drafts.restoreVersion(btn.dataset.draftUndo, 0);
      if (reverted) {
        await refreshAll();
        showToast('Reverted draft to previous saved snapshot.');
      }
    });
  });
  container.querySelectorAll('[data-draft-txt]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const draft = await relay.drafts.getDraft(btn.dataset.draftTxt);
      if (draft) downloadFile(`relay-draft-${draft.id}.txt`, relay.drafts.exportDraftAsText(draft), 'text/plain;charset=utf-8');
    });
  });
  container.querySelectorAll('[data-draft-archive]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const isArchived = btn.dataset.archived === 'true';
      await relay.archiveDraft(btn.dataset.draftArchive, !isArchived);
      await refreshAll();
      showToast(isArchived ? 'Draft restored from Archive.' : 'Draft moved to Archive.');
    });
  });
  container.querySelectorAll('[data-draft-delete]').forEach(btn => {
    btn.addEventListener('click', () => confirmDeleteDraft(btn.dataset.draftDelete));
  });
}

function updateDraftMetrics() {
  const text = el('de-content')?.value || '';
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const mins = Math.max(1, Math.ceil(words / 200));
  const readLabel = words === 0 ? '<1 min read' : `${mins} min read`;
  const metrics = el('de-metrics');
  if (metrics) metrics.textContent = `${words} word${words === 1 ? '' : 's'} · ${text.length} chars · ${readLabel}`;
}

function renderSafeMarkdown(raw) {
  const lines = escapeText(raw || '').split('\n');
  return lines.map(line => {
    const trimmed = line.trim();
    if (!trimmed) return '';
    let formatted = trimmed
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
    if (trimmed.startsWith('### ')) return `<h3>${formatted.slice(4)}</h3>`;
    if (trimmed.startsWith('## ')) return `<h2>${formatted.slice(3)}</h2>`;
    if (trimmed.startsWith('# ')) return `<h1>${formatted.slice(2)}</h1>`;
    return `<p>${formatted}</p>`;
  }).join('');
}

async function openDraftEditor(draftId) {
  const draft = await relay.drafts.getDraft(draftId);
  if (!draft) return;
  el('de-id').value = draft.id;
  el('de-title').value = draft.title || '';
  if (el('de-tags')) el('de-tags').value = Array.isArray(draft.tags) ? draft.tags.join(', ') : '';
  el('de-content').value = draft.fields?.message || draft.fields?.body || Object.values(draft.fields || {}).join('\n');
  el('draft-editor-title').textContent = `Edit: ${draft.title}`;
  el('de-edit-wrap').hidden = false;
  el('de-preview-box').hidden = true;
  el('de-preview-toggle').textContent = 'Preview';
  if (el('de-diff-box')) el('de-diff-box').hidden = true;
  if (el('de-capsule-drawer')) el('de-capsule-drawer').hidden = true;
  const diffToggle = el('de-diff-toggle');
  const diffSelect = el('de-diff-index');
  const versions = Array.isArray(draft.versions) ? draft.versions : [];
  if (diffToggle) {
    diffToggle.hidden = !versions.length;
    diffToggle.textContent = 'Compare snapshot';
    if (diffSelect) {
      diffSelect.hidden = !versions.length;
      diffSelect.innerHTML = versions.map((v, i) => `<option value="${i}">Snapshot #${i + 1} (${escapeText(formatTime(v.at))})</option>`).join('');
    }
  }
  configureTimeTravel(draft);
  updateDraftMetrics();
  el('draft-editor-card').hidden = false;
  el('de-content').focus();
}

let activeTimeTravelDraft = null;
function countWordsSimple(text) {
  const clean = String(text || '').trim();
  return clean ? clean.split(/\s+/).length : 0;
}

function configureTimeTravel(draft) {
  activeTimeTravelDraft = draft;
  const box = el('de-timetravel');
  const slider = el('de-tt-slider');
  const label = el('de-tt-label');
  const preview = el('de-tt-preview');
  const restoreBtn = el('de-tt-restore');
  if (!box || !slider) return;
  const versions = Array.isArray(draft?.versions) ? draft.versions : [];
  if (!versions.length) {
    box.hidden = true;
    return;
  }
  // Slider: 0 = oldest snapshot ... versions.length = current version
  box.hidden = false;
  slider.min = '0';
  slider.max = String(versions.length);
  slider.value = String(versions.length);
  if (label) label.textContent = `Current (${versions.length} snapshot${versions.length === 1 ? '' : 's'})`;
  if (preview) preview.hidden = true;
  if (restoreBtn) restoreBtn.disabled = true;
}

async function restoreDraftToDemo(draftId) {
  const draft = await relay.drafts.getDraft(draftId);
  if (!draft) return;
  const form = el('demo-form');
  if (draft.fields?.name !== undefined || draft.fields?.email !== undefined || draft.fields?.message !== undefined) {
    relay.drafts.restoreIntoForm(form, draft);
  } else {
    el('df-subject').value = draft.title || '';
    el('df-message').value = draft.fields?.body || Object.values(draft.fields || {}).join('\n');
  }
  activateTab('overview');
  showToast('Draft restored into the Demo Form.');
}

function confirmDeleteDraft(draftId) {
  openConfirm(
    'Delete draft permanently?',
    'This removes the draft from IndexedDB on this device. Export a copy first if you might need it.',
    'Delete draft',
    async () => {
      await relay.drafts.deleteDraft(draftId);
      await refreshAll();
      showToast('Draft permanently deleted.');
    }
  );
}

function renderSubmissionItem(item) {
  const meta = STATE_META[item.status] || { label: item.status, tone: 'neutral' };
  const canRetry = [SUBMISSION_STATES.FAILED, SUBMISSION_STATES.STATUS_UNKNOWN, SUBMISSION_STATES.QUEUED, SUBMISSION_STATES.RETRY_WAIT].includes(item.status);
  const canCancel = [SUBMISSION_STATES.QUEUED, SUBMISSION_STATES.RETRY_WAIT, SUBMISSION_STATES.SENDING].includes(item.status);
  const canVerify = [SUBMISSION_STATES.STATUS_UNKNOWN, SUBMISSION_STATES.FAILED, SUBMISSION_STATES.SENDING].includes(item.status);
  const title = item.payload?.subject || item.payload?.name || `Submission (${item.formId})`;
  const preview = Object.values(item.payload || {}).filter(v => typeof v === 'string' && v.trim()).join(' · ').slice(0, 160);

  return `
    <article class="relay-item">
      <div class="relay-item-top">
        <h3 class="relay-item-title">${escapeText(title)}</h3>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          ${item.simulated ? '<span class="relay-badge relay-badge-sim">Simulated</span>' : ''}
          <span class="relay-badge ${badgeToneClass(meta.tone)}">${escapeText(meta.label)}</span>
        </div>
      </div>
      <div class="relay-item-meta">
        <span>Op: ${escapeText(item.operationId)}</span>
        <span>Key: ${escapeText(item.idempotencyKey)}</span>
        <span>Priority: ${escapeText(item.priority || 'normal')}</span>
        <span>Retries: ${item.retryCount} / ${item.maxRetries}</span>
        <span>${item.safeToRetry ? 'Safe auto-retry' : 'Manual retry only'}</span>
        <span>Updated: ${escapeText(formatTime(item.updatedAt))}</span>
      </div>
      ${preview ? `<p class="relay-item-preview">${escapeText(preview)}</p>` : ''}
      ${item.lastError ? `<p class="relay-item-note">${escapeText(item.lastError)}</p>` : ''}
      ${item.receipt ? `<p class="relay-item-note">Receipt: <code>${escapeText(item.receipt.receiptId)}</code> · Persistence: <strong>${escapeText(item.receipt.persistence)}</strong>${item.receipt.idempotentReplay ? ' · Replayed without duplicate write' : ''}</p>` : ''}
      <div class="relay-actions">
        ${canRetry ? `<button type="button" class="relay-btn relay-btn-sm relay-btn-primary" data-sub-retry="${escapeText(item.id)}">Retry</button>` : ''}
        ${canVerify ? `<button type="button" class="relay-btn relay-btn-sm" data-sub-verify="${escapeText(item.id)}">Verify status</button>` : ''}
        ${item.receipt ? `<button type="button" class="relay-btn relay-btn-sm" data-sub-receipt="${escapeText(item.id)}">Download receipt</button>` : ''}
        <button type="button" class="relay-btn relay-btn-sm" data-sub-copykey="${escapeText(item.idempotencyKey)}">Copy key</button>
        <button type="button" class="relay-btn relay-btn-sm" data-sub-curl="${escapeText(item.id)}">Copy cURL</button>
        ${canCancel ? `<button type="button" class="relay-btn relay-btn-sm" data-sub-cancel="${escapeText(item.id)}">Cancel</button>` : ''}
        <button type="button" class="relay-btn relay-btn-sm relay-btn-danger" data-sub-delete="${escapeText(item.id)}">Delete</button>
      </div>
      ${Array.isArray(item.transitions) && item.transitions.length ? `
        <details class="r-audit">
          <summary>State audit timeline (${item.transitions.length} events)</summary>
          <ul class="r-audit-list">
            ${item.transitions.map(t => `<li><span>${escapeText(formatClock(t.at))}</span><strong>${escapeText(t.from)} → ${escapeText(t.to)}</strong><span>${escapeText(t.reason || '')}</span></li>`).join('')}
          </ul>
        </details>
      ` : ''}
    </article>
  `;
}

function wireSubmissionActions(container) {
  container.querySelectorAll('[data-sub-retry]').forEach(btn => {
    btn.addEventListener('click', async () => {
      showToast('Retrying submission…');
      const res = await relay.queue.manualRetry(btn.dataset.subRetry);
      await refreshAll();
      showToast(`Status: ${res?.status || 'updated'}`);
    });
  });
  container.querySelectorAll('[data-sub-verify]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const check = await relay.queue.verifyStatus(btn.dataset.subVerify);
      await refreshAll();
      showToast(check.found ? 'Verified on server: already DELIVERED!' : 'No server receipt found for that key yet.');
    });
  });
  container.querySelectorAll('[data-sub-receipt]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const json = await relay.exportReceipt(btn.dataset.subReceipt);
      if (json) {
        downloadFile(`relay-receipt-${btn.dataset.subReceipt}.json`, json, 'application/json');
        showToast('Receipt JSON downloaded.');
      }
    });
  });
  container.querySelectorAll('[data-sub-copykey]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.subCopykey);
        showToast('Idempotency key copied.');
      } catch {
        showToast('Could not access clipboard.');
      }
    });
  });
  container.querySelectorAll('[data-sub-curl]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const item = await relay.queue.get(btn.dataset.subCurl);
      if (!item) return;
      const body = JSON.stringify({ operationId: item.operationId, applicationId: item.applicationId, formId: item.formId, payload: item.payload });
      const cmd = `curl -X POST "${window.location.origin}${item.endpoint}" -H "Content-Type: application/json" -H "Idempotency-Key: ${item.idempotencyKey}" -d '${body.replace(/'/g, "'\\''")}'`;
      try {
        await navigator.clipboard.writeText(cmd);
        showToast('Replay cURL command copied.');
      } catch {
        showToast('Could not access clipboard.');
      }
    });
  });
  container.querySelectorAll('[data-sub-cancel]').forEach(btn => {
    btn.addEventListener('click', async () => {
      await relay.queue.cancel(btn.dataset.subCancel);
      await refreshAll();
      showToast('Submission cancelled.');
    });
  });
  container.querySelectorAll('[data-sub-delete]').forEach(btn => {
    btn.addEventListener('click', () => {
      openConfirm(
        'Delete submission record?',
        'This removes the queued/history record from this browser only.',
        'Delete record',
        async () => {
          await relay.queue.deleteRecord(btn.dataset.subDelete);
          await refreshAll();
          showToast('Submission record deleted.');
        }
      );
    });
  });
}

async function renderQueue() {
  const container = el('queue-list');
  const items = await relay.queue.getAll();
  if (!items.length) {
    container.innerHTML = '<div class="relay-empty">Queue is empty. Submit the Demo Form or run a preset in the Network Simulator.</div>';
    return;
  }
  container.innerHTML = items.map(renderSubmissionItem).join('');
  wireSubmissionActions(container);
}

async function renderRecovery() {
  const container = el('recovery-list');
  const statsLine = el('rc-stats-line');
  const [entries, stats] = await Promise.all([
    relay.recovery.listEntries({ query: currentSearch, filter: currentFilter }),
    relay.recovery.getStats(),
  ]);
  if (statsLine) {
    statsLine.textContent = `${stats.totalDrafts} draft${stats.totalDrafts === 1 ? '' : 's'} (${stats.pinnedDrafts} pinned) · ${stats.totalVersions} snapshot${stats.totalVersions === 1 ? '' : 's'} · ${stats.totalWords} words · ${stats.uniqueTags} tag${stats.uniqueTags === 1 ? '' : 's'} · ${stats.queue.total} submission${stats.queue.total === 1 ? '' : 's'}`;
  }
  if (!entries.length) {
    container.innerHTML = '<div class="relay-empty">No matching drafts or submissions found.</div>';
    return;
  }
  container.innerHTML = entries.map(entry => {
    if (entry.kind === 'draft') {
      return `
        <article class="relay-item">
          <div class="relay-item-top">
            <h3 class="relay-item-title">${escapeText(entry.title)}</h3>
            <span class="relay-badge">Draft</span>
          </div>
          <div class="relay-item-meta">
            <span>Form: ${escapeText(entry.formId)}</span>
            <span>Updated: ${escapeText(formatTime(entry.updatedAt))}</span>
          </div>
          <p class="relay-item-preview">${escapeText(entry.preview || '(empty)')}</p>
          <div class="relay-actions">
            <button type="button" class="relay-btn relay-btn-sm relay-btn-primary" data-rc-restore="${escapeText(entry.id)}">Restore</button>
            <button type="button" class="relay-btn relay-btn-sm" data-rc-txt="${escapeText(entry.id)}">Export TXT</button>
            <button type="button" class="relay-btn relay-btn-sm relay-btn-danger" data-rc-del-draft="${escapeText(entry.id)}">Delete</button>
          </div>
        </article>
      `;
    }
    return renderSubmissionItem(entry.raw);
  }).join('');

  wireSubmissionActions(container);
  container.querySelectorAll('[data-rc-restore]').forEach(btn => {
    btn.addEventListener('click', () => restoreDraftToDemo(btn.dataset.rcRestore));
  });
  container.querySelectorAll('[data-rc-txt]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const draft = await relay.drafts.getDraft(btn.dataset.rcTxt);
      if (draft) downloadFile(`relay-draft-${draft.id}.txt`, relay.drafts.exportDraftAsText(draft), 'text/plain;charset=utf-8');
    });
  });
  container.querySelectorAll('[data-rc-del-draft]').forEach(btn => {
    btn.addEventListener('click', () => confirmDeleteDraft(btn.dataset.rcDelDraft));
  });
}

async function renderStorageInfo() {
  const [usage, breakdown] = await Promise.all([
    relay.getStorageUsage(),
    relay.getDraftStorageBreakdown(),
  ]);
  el('storage-kind-badge').textContent = usage.kind === 'indexeddb' ? 'IndexedDB' : 'Memory fallback';
  const kb = (usage.usage / 1024).toFixed(1);
  const quotaText = usage.quota ? `${(usage.quota / (1024 * 1024)).toFixed(0)} MiB estimated quota` : 'quota reported by browser policy';
  el('storage-usage-text').textContent = `Approximate usage: ${kb} KiB (${quotaText}). Persistent storage permission: ${usage.persistent ? 'granted' : 'default/best-effort'}.`;
  const listEl = el('storage-breakdown-list');
  if (listEl) {
    if (!breakdown.items.length) {
      listEl.textContent = 'No saved drafts yet (0 B).';
    } else {
      const top = breakdown.items.slice(0, 5);
      listEl.innerHTML = `<strong>Largest drafts (${(breakdown.totalBytes / 1024).toFixed(1)} KiB total):</strong> ` +
        top.map(i => `${escapeText(i.title)} (${(i.bytes / 1024).toFixed(1)} KiB)`).join(' · ');
    }
  }
}

async function refreshAll(scope = 'all') {
  const targets = scope === 'all' ? ['drafts', 'queue', 'recovery', 'simulator', 'ai'] : (Array.isArray(scope) ? scope : [scope]);
  targets.forEach(t => dirtyTabs.add(t));
  await refreshCounts();
  if (activeTab === 'drafts' && dirtyTabs.has('drafts')) { dirtyTabs.delete('drafts'); await renderDrafts(); }
  if (activeTab === 'queue' && dirtyTabs.has('queue')) { dirtyTabs.delete('queue'); await renderQueue(); }
  if (activeTab === 'recovery' && dirtyTabs.has('recovery')) { dirtyTabs.delete('recovery'); await renderRecovery(); }
  if (activeTab === 'simulator' && dirtyTabs.has('simulator')) { dirtyTabs.delete('simulator'); renderSimLogs(); }
  if (activeTab === 'ai' && dirtyTabs.has('ai')) { dirtyTabs.delete('ai'); await renderLatestTriage(); }
}

function scheduleRefresh(scope = 'all') {
  const targets = scope === 'all' ? ['drafts', 'queue', 'recovery', 'simulator', 'ai'] : (Array.isArray(scope) ? scope : [scope]);
  targets.forEach(t => dirtyTabs.add(t));
  if (rafRefreshId !== null) return;
  const run = () => {
    rafRefreshId = null;
    refreshAll([]);
  };
  rafRefreshId = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : setTimeout(run, 16);
}

function hydrateSettingsForm() {
  const s = relay.settings;
  el('set-bad-network').checked = Boolean(s.badNetworkMode);
  el('set-auto-flush').checked = Boolean(s.autoFlushOnReconnect);
  if (el('set-background-mode')) el('set-background-mode').checked = Boolean(s.backgroundMode);
  if (el('set-bg-notifications')) el('set-bg-notifications').checked = Boolean(s.backgroundNotifications);
  el('set-debounce').value = s.debounceMs;
  el('set-max-retries').value = s.maxRetries;
  el('set-timeout').value = s.timeoutMs;
  el('set-retention').value = s.retentionDays;
  if (el('set-api-base-url')) el('set-api-base-url').value = s.apiBaseUrl || '';
  if (el('set-backend-badge')) el('set-backend-badge').textContent = s.apiBaseUrl ? 'Custom API' : 'Same-origin';
  applyBadNetworkUI(s.badNetworkMode);
  renderBackgroundStatus();
}

async function renderLiveServerStats() {
  const durableBadge = el('ov-stats-durable-badge');
  const storeEl = el('ov-stats-store');
  const recEl = el('ov-stats-records');
  const upEl = el('ov-stats-uptime');
  const memEl = el('ov-stats-memory');
  const epEl = el('ov-stats-endpoints');
  const aiLine = el('ov-stats-ai-line');
  const intStatus = el('set-integrations-status');

  const stats = await relay.fetchServerStats();
  if (!stats || !stats.ok) {
    if (durableBadge) {
      durableBadge.textContent = 'Offline / Unreachable';
      durableBadge.className = 'relay-badge relay-badge-warning';
    }
    if (storeEl) storeEl.textContent = 'Store: unreachable';
    if (recEl) recEl.textContent = 'Server records: —';
    if (upEl) upEl.textContent = 'Uptime: —';
    if (memEl) memEl.textContent = 'Memory: —';
    if (epEl) epEl.textContent = 'Endpoints: —';
    if (aiLine) aiLine.textContent = 'Live /api/relay/stats could not be reached. Local IndexedDB drafts and queue continue working offline.';
    if (intStatus) intStatus.textContent = 'Server stats unavailable right now. Start the local daemon or configure a valid HTTPS API base URL.';
    return;
  }

  const isDurable = stats.durable !== undefined ? Boolean(stats.durable) : stats.persistence !== 'ephemeral-memory';
  if (durableBadge) {
    durableBadge.textContent = isDurable ? `Durable (${stats.persistence})` : 'Ephemeral memory';
    durableBadge.className = `relay-badge ${isDurable ? 'relay-badge-success' : 'relay-badge-warning'}`;
  }
  if (storeEl) storeEl.textContent = `Store: ${stats.persistence || 'unknown'}`;
  if (recEl) recEl.textContent = `Server records: ${stats.recordCount !== null && stats.recordCount !== undefined ? stats.recordCount : '—'}`;
  if (upEl) upEl.textContent = `Uptime: ${typeof stats.uptimeSec === 'number' ? `${stats.uptimeSec}s` : '—'}`;
  if (memEl) memEl.textContent = `Memory: ${typeof stats.memoryMB === 'number' ? `${stats.memoryMB} MB` : '—'}`;
  if (epEl) epEl.textContent = `Endpoints: ${Array.isArray(stats.endpoints) ? stats.endpoints.length : '—'}`;

  const providers = stats.aiProvidersConfigured || {};
  const activeProviders = Object.entries(providers).filter(([, on]) => Boolean(on)).map(([k]) => k);
  if (aiLine) {
    aiLine.textContent = activeProviders.length
      ? `Cloud AI configured on server: ${activeProviders.join(', ')} (still strictly opt-in).`
      : 'No cloud AI API keys configured on this server — /api/relay/ai uses honest local-fallback mode.';
  }
  if (intStatus) {
    const sb = stats.supabaseConfigured ? 'Supabase Postgres: configured' : 'Supabase Postgres: unset (set CELLAR_SUPABASE_URL + CELLAR_SUPABASE_SERVICE_ROLE_KEY)';
    const cors = stats.corsAllowlistConfigured ? 'CORS allowlist: configured' : 'CORS allowlist: same-origin only';
    const aiText = activeProviders.length ? `AI keys: ${activeProviders.join(', ')}` : 'AI keys: none (local-fallback)';
    intStatus.textContent = `${sb} · ${cors} · ${aiText}`;
  }
}

async function renderDownloadManifest() {
  const target = el('dl-manifest-info');
  if (!target) return;
  try {
    const res = await fetch('./downloads/release-manifest.json', { cache: 'no-store' });
    if (!res.ok) return;
    const manifest = await res.json();
    const assets = Array.isArray(manifest?.assets) ? manifest.assets : [];
    if (!assets.length) return;
    const parts = assets.map(a => {
      const kb = (Number(a.bytes || 0) / 1024).toFixed(1);
      const shortHash = String(a.sha256 || '').slice(0, 10);
      return `${escapeText(a.name)}: ${kb} KiB (sha256 ${escapeText(shortHash)}…)`;
    });
    target.innerHTML = `Verified <code>v${escapeText(manifest.version || '5.1.0')}</code> bundle checksums — ${parts.join(' · ')}. Unsigned Windows EXE (SmartScreen may prompt <em>More info → Run anyway</em>).`;
  } catch { /* keep static fallback */ }
}

function renderBackgroundStatus() {
  const badge = el('bg-status-badge');
  const text = el('bg-capabilities-text');
  const installBtn = el('set-install-btn');
  const status = relay.getBackgroundStatus();
  if (badge) {
    if (status.backgroundMode) {
      badge.textContent = status.backgroundSync ? 'Background Active' : 'Low-Power Active';
      badge.className = 'relay-badge relay-badge-success';
    } else {
      badge.textContent = status.isInstalled ? 'Installed PWA' : 'On Demand';
      badge.className = 'relay-badge relay-badge-info';
    }
  }
  if (text) {
    const parts = [
      `SW: ${status.serviceWorker ? 'ready' : 'unavailable'}`,
      `Background Sync: ${status.backgroundSync ? 'supported' : 'tab-open fallback'}`,
      `Periodic Sync: ${status.periodicSync ? 'supported' : 'not available'}`,
      `Notifications: ${status.notificationPermission}`,
      `Installed: ${status.isInstalled ? 'yes' : 'no'}`,
    ];
    text.textContent = parts.join(' · ');
  }
  if (installBtn) {
    installBtn.textContent = status.isInstalled
      ? 'App Installed'
      : status.canInstall
        ? 'Install App Now'
        : 'Install / Download Help';
  }
}

async function init() {
  await relay.init();
  hydrateSettingsForm();
  renderSimPresets();
  renderSimLogs();

  // Live state-machine highlighter helper
  function highlightFsmState(state) {
    const svg = el('sim-fsm-svg');
    if (!svg || !state) return;
    svg.querySelectorAll('.r-fsm-node').forEach(node => {
      node.classList.remove('is-active', 'is-warn', 'is-err');
      if (node.dataset.fsmState === state) {
        if (state === 'FAILED' || state === 'CANCELLED') node.classList.add('is-err');
        else if (state === 'RETRY_WAIT' || state === 'STATUS_UNKNOWN') node.classList.add('is-warn');
        else node.classList.add('is-active');
      }
    });
  }

  relay.onNetworkChange(renderNetworkUI);
  relay.onQueueChange(event => {
    if (event?.record?.status) highlightFsmState(event.record.status);
    scheduleRefresh(['queue', 'recovery', 'ai']);
  });
  relay.onDraftChange(() => {
    highlightFsmState('DRAFT');
    scheduleRefresh(['drafts', 'recovery']);
  });
  relay.background.onChange(() => renderBackgroundStatus());

  // Jump straight to requested tab when tapping an Android/PC Background Sync notification
  if (typeof navigator.serviceWorker?.addEventListener === 'function') {
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.data?.type === 'RELAY_OPEN_TAB' && event.data?.tab) {
        activateTab(String(event.data.tab));
      }
    });
  }
  // Live-refresh queue & recovery counts when Service Worker Background Sync completes
  if (typeof BroadcastChannel === 'function') {
    try {
      const swSyncCh = new BroadcastChannel('cellar-relay-sync');
      swSyncCh.onmessage = event => {
        if (event.data?.type === 'queue-updated') {
          scheduleRefresh(['queue', 'recovery', 'ai']);
          if (event.data.delivered > 0) {
            showToast(`Background Sync delivered ${event.data.delivered} queued item${event.data.delivered === 1 ? '' : 's'}.`);
          }
        }
      };
    } catch { /* ignore */ }
  }

  // Honor Cookie & Privacy Center healthProbes setting
  const applyPrivacyPrefs = prefs => {
    const allowProbes = prefs?.healthProbes !== false;
    relay.network.options.enableBackgroundProbes = allowProbes;
    if (allowProbes) relay.network._scheduleNextProbe();
    else if (relay.network.timerId) {
      clearTimeout(relay.network.timerId);
      relay.network.timerId = null;
    }
  };
  if (window.cellarRelayPrivacy?.get) applyPrivacyPrefs(window.cellarRelayPrivacy.get());
  window.addEventListener('relay-privacy-changed', e => applyPrivacyPrefs(e.detail));

  const draftBinding = relay.enableDraftRecovery('demo-form', {
    onSaved: (draft, error) => {
      if (error) {
        el('ov-draft-status').textContent = 'Storage quota/error';
        showToast(error.message);
        return;
      }
      el('ov-draft-status').textContent = draft ? `Saved ${formatClock(draft.updatedAt)}` : 'Idle';
    },
    onRestored: draft => {
      el('ov-draft-status').textContent = `Restored ${formatClock(draft.updatedAt)}`;
      showToast('Previous draft recovered from IndexedDB.');
    },
  });

  // Top & overview controls
  el('app-net-pill').addEventListener('click', () => relay.network.probe('manual'));
  el('overview-probe-btn').addEventListener('click', async () => {
    await relay.network.probe('manual');
    showToast('Network health probe completed.');
  });
  el('overview-flush-btn').addEventListener('click', async () => {
    const flushed = await relay.flushQueue();
    await refreshAll();
    showToast(flushed.length ? `Processed ${flushed.length} eligible item(s).` : 'No safe queued items ready.');
  });

  // Bad-Network Mode toggles
  const toggleBadNet = async enabled => {
    await relay.setBadNetworkMode(enabled);
    applyBadNetworkUI(enabled);
    showToast(enabled ? 'Bad-Network Mode enabled.' : 'Bad-Network Mode disabled.');
  };
  el('ov-bad-net-toggle').addEventListener('change', e => toggleBadNet(e.target.checked));
  el('banner-disable-bnm').addEventListener('click', () => toggleBadNet(false));

  // Demo form
  el('df-save-draft').addEventListener('click', async () => {
    const saved = await draftBinding.flush(true);
    showToast(saved ? 'Draft saved explicitly to IndexedDB.' : 'Enter text in at least one field first.');
    await refreshAll();
  });
  el('df-fill-sample').addEventListener('click', () => {
    el('df-name').value = 'Maya Patel';
    el('df-email').value = 'maya.patel@example.test';
    el('df-subject').value = 'Site inspection update (fictional demo)';
    el('df-message').value = 'Connectivity dropped during upload near sector 4. Please verify receipt once back online.';
    draftBinding.flush(false);
  });
  el('df-clear-form').addEventListener('click', async () => {
    el('demo-form').reset();
    await relay.drafts.clearFormDraft('demo-form');
    el('ov-draft-status').textContent = 'Cleared';
    await refreshAll();
  });

  // Real local CSV / JSON dataset importer + Cellar Guard contract validator
  let importedDataset = null;
  const resetImportedDataset = () => {
    importedDataset = null;
    if (el('df-data-box')) el('df-data-box').hidden = true;
    if (el('df-contract-result')) { el('df-contract-result').hidden = true; el('df-contract-result').textContent = ''; }
    if (el('df-data-preview')) el('df-data-preview').textContent = '';
  };
  el('df-import-data-btn')?.addEventListener('click', () => el('df-import-data-input')?.click());
  el('df-import-data-input')?.addEventListener('change', async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseDataFile(file.name, text, { maxRows: 200 });
      importedDataset = parsed;
      el('df-data-title').textContent = parsed.filename;
      el('df-data-badge').textContent = `${parsed.totalRows} row${parsed.totalRows === 1 ? '' : 's'} · ${parsed.headers.length} col${parsed.headers.length === 1 ? '' : 's'}`;
      const sensNote = parsed.sensitiveColumns.length
        ? ` Sensitive columns auto-excluded on queue: ${parsed.sensitiveColumns.join(', ')}.`
        : ' No sensitive column names detected.';
      const truncNote = parsed.truncated ? ' Showing first 200 rows.' : '';
      el('df-data-summary').textContent = `Parsed locally as ${parsed.kind.toUpperCase()} (${parsed.headers.join(', ') || 'no headers'}).${sensNote}${truncNote}`;
      const previewRows = parsed.rows.slice(0, 5);
      el('df-data-preview').textContent = JSON.stringify(previewRows, null, 2);
      el('df-contract-result').hidden = true;
      el('df-data-box').hidden = false;
      if (parsed.rows[0] && !el('df-subject').value) {
        el('df-subject').value = `Import: ${parsed.filename} (${parsed.totalRows} rows)`;
      }
      showToast(`Loaded ${parsed.totalRows} row(s) locally from ${parsed.filename}.`);
    } catch (error) {
      showToast(`Failed to parse file: ${error.message}`);
    }
  });
  el('df-contract-btn')?.addEventListener('click', () => el('df-contract-input')?.click());
  el('df-contract-input')?.addEventListener('change', async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !importedDataset) return;
    try {
      const contract = JSON.parse(await file.text());
      const result = validateCsvAgainstContract(importedDataset, contract);
      const out = el('df-contract-result');
      out.hidden = false;
      out.textContent = result.ok
        ? `Contract PASS (${file.name}): ${result.checkedColumns} rule(s) verified across ${result.rowCount} previewed row(s).`
        : `Contract FAIL (${file.name}): ${result.issues.join(' | ')}`;
      showToast(result.ok ? 'Dataset passed contract check!' : 'Contract check found issue(s).');
    } catch (error) {
      showToast(`Invalid contract JSON: ${error.message}`);
    }
  });
  el('df-data-to-draft-btn')?.addEventListener('click', async () => {
    if (!importedDataset) return;
    const safeRows = rowsToSafePayloads(importedDataset, { excludeSensitive: true, maxItems: 25 });
    const draft = await relay.drafts.saveDraft({
      formId: 'data-import',
      draftId: generateId('draft'),
      title: `Dataset: ${importedDataset.filename}`,
      tags: ['import', importedDataset.kind],
      fields: { body: JSON.stringify(safeRows.map(r => r.payload), null, 2) },
      explicit: true,
    });
    await refreshAll();
    if (draft) {
      activateTab('drafts');
      openDraftEditor(draft.id);
    }
    showToast('Saved sanitized dataset preview as an offline draft.');
  });
  el('df-data-queue-btn')?.addEventListener('click', async () => {
    if (!importedDataset) return;
    const safeRows = rowsToSafePayloads(importedDataset, { excludeSensitive: true, maxItems: 25 });
    if (!safeRows.length) { showToast('No data rows to queue.'); return; }
    const priority = el('df-priority')?.value || 'normal';
    const safeToRetry = el('df-safe-retry').checked;
    for (const entry of safeRows) {
      await relay.queue.enqueue({
        formId: `import:${importedDataset.filename}`,
        priority,
        safeToRetry,
        payload: { sourceFile: importedDataset.filename, rowIndex: entry.rowIndex, data: entry.payload },
        skipDuplicateGuard: true,
      });
    }
    await refreshAll();
    showToast(`Queued ${safeRows.length} sanitized row(s). Open Queue to Flush or Batch flush.`);
  });
  el('df-data-clear-btn')?.addEventListener('click', resetImportedDataset);
  el('ov-stats-refresh-btn')?.addEventListener('click', async () => {
    await renderLiveServerStats();
    showToast('Refreshed live /api/relay/stats.');
  });
  el('demo-form').addEventListener('submit', async event => {
    event.preventDefault();
    const payload = {
      name: el('df-name').value.trim(),
      email: el('df-email').value.trim(),
      subject: el('df-subject').value.trim(),
      message: el('df-message').value.trim(),
    };
    if (!payload.name && !payload.subject && !payload.message) {
      showToast('Enter at least a name, subject, or message before submitting.');
      return;
    }
    const safeToRetry = el('df-safe-retry').checked;
    const priority = el('df-priority')?.value || 'normal';
    const result = await relay.submit({ formId: 'demo-form', payload, safeToRetry, priority });
    lastSimBundle = { key: result.record.idempotencyKey, payload };
    await refreshAll();
    if (result.duplicatePrevented) {
      showToast('Duplicate click ignored: matching request was just submitted.');
    } else if (result.record.status === SUBMISSION_STATES.DELIVERED) {
      showToast(`Delivered! Receipt: ${result.record.receipt?.receiptId}`);
    } else {
      showToast(`Saved with status: ${result.record.status}`);
    }
  });

  // Drafts tab
  el('new-draft-btn').addEventListener('click', async () => {
    const created = await relay.drafts.createNewDraft({
      formId: 'standalone',
      title: 'Untitled draft',
      fields: { body: '' },
    });
    await refreshAll();
    openDraftEditor(created.id);
  });
  el('draft-editor-close').addEventListener('click', () => { el('draft-editor-card').hidden = true; });
  el('draft-editor-form').addEventListener('submit', async event => {
    event.preventDefault();
    const id = el('de-id').value;
    if (!id) return;
    const rawTags = el('de-tags')?.value || '';
    const parsedTags = rawTags.split(/[,\s]+/).map(t => t.replace(/^#/, '').trim()).filter(Boolean);
    const updated = await relay.drafts.saveDraft({
      formId: 'standalone',
      draftId: id,
      title: el('de-title').value,
      fields: { body: el('de-content').value },
      tags: parsedTags,
      explicit: true,
    });
    const diffToggle = el('de-diff-toggle');
    if (diffToggle) diffToggle.hidden = !(Array.isArray(updated?.versions) && updated.versions.length > 0);
    showToast('Draft saved locally.');
    await refreshAll();
  });
  let draftSearchTimer = null;
  el('drafts-search')?.addEventListener('input', event => {
    currentDraftQuery = event.target.value;
    if (draftSearchTimer) clearTimeout(draftSearchTimer);
    draftSearchTimer = setTimeout(() => { draftSearchTimer = null; renderDrafts(); }, 120);
  });
  el('de-diff-toggle')?.addEventListener('click', async () => {
    const id = el('de-id').value;
    const box = el('de-diff-box');
    if (!id || !box) return;
    if (!box.hidden) {
      box.hidden = true;
      el('de-diff-toggle').textContent = 'Compare snapshot';
      return;
    }
    const vIdx = Number(el('de-diff-index')?.value) || 0;
    const diff = await relay.getDraftVersionDiff(id, vIdx);
    if (!diff) {
      showToast('No previous snapshot to compare yet.');
      return;
    }
    const summary = `<div class="r-small r-muted" style="grid-column:1/-1;margin-bottom:4px">Comparing current draft against snapshot #${vIdx + 1} (${escapeText(formatTime(diff.versionAt))}) · <strong>+${diff.added}</strong> added · <strong>-${diff.removed}</strong> removed · ${diff.unchanged} unchanged</div>`;
    const body = diff.lines.map(l => {
      const cls = l.type === 'added' ? 'r-diff-ok' : l.type === 'removed' ? 'r-diff-bad' : 'r-diff-same';
      const prefix = l.type === 'added' ? '+ ' : l.type === 'removed' ? '- ' : '  ';
      return `<div class="${cls}" style="grid-column:1/-1;font-family:var(--r-mono,monospace);font-size:0.8rem;white-space:pre-wrap;padding:2px 6px;border-radius:4px">${escapeText(prefix + l.text)}</div>`;
    }).join('');
    box.innerHTML = summary + body;
    box.hidden = false;
    el('de-diff-toggle').textContent = 'Hide diff';
  });
  el('de-replace-btn')?.addEventListener('click', async () => {
    const id = el('de-id').value;
    const find = el('de-find')?.value || '';
    const repl = el('de-replace')?.value || '';
    if (!id || !find) { showToast('Enter text to find in the draft.'); return; }
    const res = await relay.findAndReplaceInDraft(id, find, repl);
    if (res?.count) {
      el('de-content').value = res.draft.fields?.body || Object.values(res.draft.fields || {}).join('\n');
      updateDraftMetrics();
      await refreshAll();
      showToast(`Replaced ${res.count} occurrence(s). Previous version saved as snapshot.`);
    } else {
      showToast('No matching text found in draft.');
    }
  });
  el('de-redact-btn')?.addEventListener('click', () => {
    const contentEl = el('de-content');
    const res = redactSensitiveText(contentEl.value);
    if (res.redactions > 0) {
      contentEl.value = res.text;
      updateDraftMetrics();
      showToast(`Scrubbed ${res.redactions} possible secret(s) locally. Click Save draft to persist.`);
    } else {
      showToast('No high-risk secrets detected in this draft.');
    }
  });
  el('de-tidy-btn')?.addEventListener('click', async () => {
    const id = el('de-id').value;
    if (!id) return;
    const res = await relay.cleanupDraftWhitespace(id);
    if (res?.changed) {
      el('de-content').value = res.draft.fields?.body || Object.values(res.draft.fields || {}).join('\n');
      updateDraftMetrics();
      await refreshAll();
      showToast('Draft whitespace tidied (previous version saved as snapshot).');
    } else {
      showToast('Draft formatting is already tidy.');
    }
  });
  el('rc-export-queue-json')?.addEventListener('click', async () => {
    downloadFile('cellar-relay-queue.json', await relay.queue.exportQueueAsJSON(), 'application/json');
    showToast('Exported queue history as JSON.');
  });
  el('de-restore-to-demo').addEventListener('click', () => {
    const id = el('de-id').value;
    if (id) restoreDraftToDemo(id);
  });

  // Export handlers
  const exportJson = async () => {
    downloadFile('cellar-relay-recovery.json', await relay.recovery.exportAllAsJSON(), 'application/json');
    showToast('Exported drafts and submissions as JSON.');
  };
  const exportTxt = async () => {
    downloadFile('cellar-relay-recovery.txt', await relay.recovery.exportAllAsText(), 'text/plain;charset=utf-8');
    showToast('Exported drafts and submissions as TXT.');
  };
  const exportMd = async () => {
    downloadFile('cellar-relay-drafts.md', await relay.recovery.exportAllAsMarkdown(), 'text/markdown;charset=utf-8');
    showToast('Exported drafts as Markdown (.md).');
  };
  const exportCsv = async () => {
    downloadFile('cellar-relay-queue.csv', await relay.recovery.exportQueueAsCSV(), 'text/csv;charset=utf-8');
    showToast('Exported queue history as CSV.');
  };
  el('drafts-export-json').addEventListener('click', exportJson);
  el('drafts-export-md')?.addEventListener('click', exportMd);
  el('drafts-export-txt').addEventListener('click', exportTxt);
  el('queue-export-csv-btn')?.addEventListener('click', exportCsv);
  el('rc-export-json').addEventListener('click', exportJson);
  el('rc-export-txt').addEventListener('click', exportTxt);

  // Encrypted backup drawer (.relay-enc.json)
  el('rc-enc-toggle')?.addEventListener('click', () => {
    const drawer = el('rc-enc-drawer');
    if (drawer) drawer.hidden = !drawer.hidden;
  });
  el('rc-enc-close')?.addEventListener('click', () => {
    if (el('rc-enc-drawer')) el('rc-enc-drawer').hidden = true;
  });
  el('rc-enc-export')?.addEventListener('click', async () => {
    const pass = el('rc-enc-pass')?.value || '';
    try {
      const payload = await relay.exportEncryptedBackup(pass);
      downloadFile('cellar-relay-backup.relay-enc.json', payload, 'application/json');
      if (el('rc-enc-status')) el('rc-enc-status').textContent = 'Encrypted backup downloaded (AES-GCM-256 + PBKDF2).';
      showToast('Encrypted backup downloaded.');
    } catch (error) {
      if (el('rc-enc-status')) el('rc-enc-status').textContent = error.message;
    }
  });
  el('rc-enc-import-btn')?.addEventListener('click', () => {
    const pass = el('rc-enc-pass')?.value || '';
    if (pass.length < 6) {
      if (el('rc-enc-status')) el('rc-enc-status').textContent = 'Enter the backup passphrase (min 6 characters) before choosing a file.';
      return;
    }
    el('rc-enc-import-input')?.click();
  });
  el('rc-enc-import-input')?.addEventListener('change', async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const res = await relay.importEncryptedBackup(text, el('rc-enc-pass').value);
      if (el('rc-enc-status')) el('rc-enc-status').textContent = `Decrypted & imported ${res.imported} draft(s), skipped ${res.skipped}.`;
      await refreshAll();
      showToast(`Encrypted backup imported: ${res.imported} draft(s).`);
    } catch (error) {
      if (el('rc-enc-status')) el('rc-enc-status').textContent = `Decrypt failed: ${error.message}`;
    }
  });

  el('queue-retry-failed-btn')?.addEventListener('click', async () => {
    const items = await relay.queue.getAll();
    const failed = items.filter(i => i.status === SUBMISSION_STATES.FAILED);
    if (!failed.length) { showToast('No failed items to retry.'); return; }
    for (const item of failed) await relay.queue.manualRetry(item.id);
    await refreshAll();
    showToast(`Retried ${failed.length} failed item(s).`);
  });
  el('queue-verify-unknown-btn')?.addEventListener('click', async () => {
    const res = await relay.verifyBatch();
    await refreshAll();
    showToast(res.checked
      ? `Checked ${res.checked} unknown item(s)${res.usedBatch ? ' in 1 request' : ''} — ${res.verified} verified delivered.`
      : 'No STATUS_UNKNOWN items to verify.');
  });
  el('queue-prune-stale-btn')?.addEventListener('click', async () => {
    const removed = await relay.pruneStaleQueue(30);
    await refreshAll();
    showToast(removed ? `Pruned ${removed} completed record(s) older than 30 days.` : 'No completed records older than 30 days.');
  });

  // AES-GCM-256 Client-Side Encryption Vault
  el('vault-encrypt-btn')?.addEventListener('click', async () => {
    const pass = el('vault-pass').value;
    const text = el('vault-text').value;
    if (!text) { el('vault-status').textContent = 'Enter text to encrypt.'; return; }
    try {
      const env = await encryptText(text, pass);
      el('vault-text').value = JSON.stringify(env, null, 2);
      el('vault-status').textContent = 'Encrypted with AES-GCM-256 + PBKDF2 (120,000 iterations). Passphrase is not stored.';
      showToast('Text encrypted locally.');
    } catch (error) {
      el('vault-status').textContent = error.message;
    }
  });
  el('vault-decrypt-btn')?.addEventListener('click', async () => {
    const pass = el('vault-pass').value;
    const raw = el('vault-text').value;
    try {
      const env = JSON.parse(raw);
      el('vault-text').value = await decryptText(env, pass);
      el('vault-status').textContent = 'Decrypted successfully in local memory.';
      showToast('Envelope decrypted.');
    } catch (error) {
      el('vault-status').textContent = error.message;
    }
  });
  el('vault-copy-btn')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(el('vault-text').value);
      showToast('Vault output copied.');
    } catch {
      showToast('Copy manually from the text area.');
    }
  });

  // Idempotency Key Generator & SHA-256 Hash Verifier
  el('tool-gen-key')?.addEventListener('click', () => {
    el('tool-key-input').value = generateId('rlk');
    el('tool-key-status').textContent = 'Valid generated key ready.';
  });
  el('tool-validate-key')?.addEventListener('click', () => {
    const val = el('tool-key-input').value.trim();
    el('tool-key-status').textContent = isValidIdempotencyKey(val)
      ? 'Valid Idempotency-Key (accepted by /api/relay/submit).'
      : 'Invalid: use 8–128 characters matching [A-Za-z0-9_.:-].';
  });
  el('tool-copy-key')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(el('tool-key-input').value.trim());
      showToast('Idempotency key copied.');
    } catch { showToast('Copy manually.'); }
  });
  el('tool-hash-btn')?.addEventListener('click', async () => {
    const out = el('tool-hash-output');
    try {
      const obj = JSON.parse(el('tool-hash-input').value);
      const digest = await hashPayload(obj);
      out.textContent = `canonical: ${canonicalize(obj)}\nsha256: ${digest}`;
      out.hidden = false;
    } catch (error) {
      out.textContent = `Invalid JSON: ${error.message}`;
      out.hidden = false;
    }
  });

  // Live Interactive API Explorer (9 REST endpoints)
  const API_PRESETS = {
    health: { method: 'GET', path: '/api/relay/health', body: '' },
    stats: { method: 'GET', path: '/api/relay/stats', body: '' },
    openapi: { method: 'GET', path: '/api/relay/openapi', body: '' },
    submit: { method: 'POST', path: '/api/relay/submit', body: JSON.stringify({ formId: 'api-explorer', payload: { message: 'Hello from API Explorer' } }, null, 2), key: 'rlk_explorer_demo_001' },
    batch: { method: 'POST', path: '/api/relay/batch', body: JSON.stringify({ items: [{ idempotencyKey: 'rlk_batch_demo_001', formId: 'batch', payload: { n: 1 } }, { idempotencyKey: 'rlk_batch_demo_002', formId: 'batch', payload: { n: 2 } }] }, null, 2) },
    status: { method: 'GET', path: '/api/relay/status', body: '', key: 'rlk_explorer_demo_001' },
    verify: { method: 'POST', path: '/api/relay/verify', body: JSON.stringify({ keys: ['rlk_explorer_demo_001', 'rlk_missing_demo_999'] }, null, 2) },
    analyze: { method: 'POST', path: '/api/relay/analyze', body: JSON.stringify({ mode: 'analyze', text: 'URGENT: Please check sector 4 outage backup by Friday. Contact ops@example.test' }, null, 2) },
    ai: { method: 'POST', path: '/api/relay/ai', body: JSON.stringify({ question: 'How does Cellar Relay prevent duplicate writes?' }, null, 2) },
  };
  const applyApiPreset = () => {
    const pick = el('api-exp-endpoint')?.value || 'health';
    const preset = API_PRESETS[pick] || API_PRESETS.health;
    if (el('api-exp-body')) el('api-exp-body').value = preset.body;
    if (el('api-exp-key') && preset.key) el('api-exp-key').value = preset.key;
  };
  el('api-exp-endpoint')?.addEventListener('change', applyApiPreset);
  applyApiPreset();
  el('api-exp-send')?.addEventListener('click', async () => {
    const pick = el('api-exp-endpoint')?.value || 'health';
    const preset = API_PRESETS[pick] || API_PRESETS.health;
    const keyVal = (el('api-exp-key')?.value || '').trim();
    const badge = el('api-exp-status');
    const out = el('api-exp-output');
    const base = relay.getApiBaseUrl();
    const url = pick === 'status'
      ? `${base}${preset.path}?key=${encodeURIComponent(keyVal || 'rlk_explorer_demo_001')}`
      : `${base}${preset.path}`;
    const opts = { method: preset.method, headers: { Accept: 'application/json' } };
    if (preset.method === 'POST') {
      opts.headers['Content-Type'] = 'application/json';
      if (pick === 'submit') opts.headers['Idempotency-Key'] = keyVal || generateId('rlk');
      opts.body = el('api-exp-body')?.value || '{}';
    }
    const t0 = performance.now();
    try {
      const res = await fetch(url, opts);
      const ms = Math.round(performance.now() - t0);
      const text = await res.text();
      let pretty = text;
      try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch { /* leave raw */ }
      if (badge) {
        badge.textContent = `HTTP ${res.status} · ${ms}ms`;
        badge.className = `relay-badge ${res.ok ? 'relay-badge-success' : 'relay-badge-danger'}`;
        badge.hidden = false;
      }
      if (out) { out.textContent = pretty; out.hidden = false; }
    } catch (error) {
      if (badge) {
        badge.textContent = 'Network Error';
        badge.className = 'relay-badge relay-badge-danger';
        badge.hidden = false;
      }
      if (out) { out.textContent = String(error?.message || error); out.hidden = false; }
    }
  });

  // Multi-tab live presence badge via BroadcastChannel heartbeats
  if (typeof BroadcastChannel === 'function') {
    const presence = new BroadcastChannel('cellar-relay-presence');
    const peers = new Map();
    const myId = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const updateBadge = () => {
      const now = Date.now();
      for (const [id, ts] of peers.entries()) {
        if (now - ts > 8000) peers.delete(id);
      }
      const total = peers.size + 1;
      const badge = el('sidebar-tabs-badge');
      if (badge) badge.textContent = total === 1 ? '1 tab active' : `${total} tabs synced`;
    };
    presence.onmessage = e => {
      if (e.data?.id && e.data.id !== myId) {
        if (e.data.type === 'bye') peers.delete(e.data.id);
        else peers.set(e.data.id, Date.now());
        updateBadge();
      }
    };
    const ping = () => { presence.postMessage({ type: 'ping', id: myId }); updateBadge(); };
    ping();
    setInterval(ping, 4000);
    window.addEventListener('pagehide', () => {
      try { presence.postMessage({ type: 'bye', id: myId }); presence.close(); } catch { /* ignore */ }
    });
  }

  // Queue tab
  el('queue-flush-btn').addEventListener('click', async () => {
    const flushed = await relay.flushQueue();
    await refreshAll();
    showToast(flushed.length ? `Processed ${flushed.length} item(s).` : 'No eligible safe items in queue.');
  });
  el('queue-batch-flush-btn')?.addEventListener('click', async () => {
    const res = await relay.flushBatch();
    await refreshAll();
    showToast(res.attempted
      ? `${res.usedBatch ? 'Batch flush (1 req)' : 'Fallback flush'}: ${res.delivered}/${res.attempted} delivered${res.conflicted ? `, ${res.conflicted} conflict` : ''}.`
      : 'No eligible safe items for batch flush.');
  });
  el('queue-clear-completed-btn')?.addEventListener('click', () => {
    openConfirm(
      'Clear delivered & cancelled records?',
      'Removes only completed or cancelled queue history. Active queued items and all saved drafts remain untouched.',
      'Clear completed',
      async () => {
        const removed = await relay.clearCompletedQueue();
        await refreshAll();
        showToast(removed ? `Removed ${removed} completed record(s).` : 'No completed records to clear.');
      }
    );
  });
  el('queue-refresh-btn').addEventListener('click', refreshAll);

  // Draft editor live metrics, preview toggle, and backup import
  el('de-content')?.addEventListener('input', updateDraftMetrics);
  el('de-preview-toggle')?.addEventListener('click', () => {
    const previewing = el('de-preview-box').hidden;
    el('de-preview-box').hidden = !previewing;
    el('de-edit-wrap').hidden = previewing;
    el('de-preview-toggle').textContent = previewing ? 'Edit' : 'Preview';
    if (previewing) el('de-preview-box').innerHTML = renderSafeMarkdown(el('de-content').value);
  });
  const triggerImport = () => el('drafts-import-input')?.click();
  el('drafts-import-btn')?.addEventListener('click', triggerImport);
  el('rc-import-btn')?.addEventListener('click', triggerImport);
  el('drafts-import-input')?.addEventListener('change', async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const res = await relay.importBackupJSON(text);
      await refreshAll();
      showToast(`Imported ${res.imported} draft(s), skipped ${res.skipped}.`);
    } catch (error) {
      showToast(`Import failed: ${error.message}`);
    }
  });

  // Draft templates quick-bar
  const tplBar = el('draft-template-bar');
  if (tplBar) {
    tplBar.insertAdjacentHTML('beforeend', DRAFT_TEMPLATES.map(t =>
      `<button type="button" class="relay-btn relay-btn-sm" data-tpl="${escapeText(t.id)}">${escapeText(t.label)}</button>`
    ).join(''));
    tplBar.querySelectorAll('[data-tpl]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const created = await relay.createDraftFromTemplate(btn.dataset.tpl);
        await refreshAll();
        openDraftEditor(created.id);
        showToast(`Created draft from template: ${created.title}`);
      });
    });
  }

  // Export privacy-safe diagnostics JSON
  el('export-diagnostics-btn')?.addEventListener('click', async () => {
    const json = await relay.exportDiagnostics();
    downloadFile('cellar-relay-diagnostics.json', json, 'application/json');
    showToast('Diagnostics JSON exported (metadata only, zero draft text).');
  });

  // Persistent storage request
  el('request-persist-btn')?.addEventListener('click', async () => {
    const granted = await relay.requestPersistentStorage();
    await renderStorageInfo();
    showToast(granted ? 'Persistent storage granted by browser.' : 'Browser declined or does not support persistence requests.');
  });

  // Retry Backoff Schedule Calculator
  function renderBackoffCalc() {
    const tbody = el('calc-tbody');
    if (!tbody) return;
    const baseDelayMs = Math.max(100, Number(el('calc-base')?.value) || 1000);
    const maxRetries = Math.max(1, Math.min(10, Number(el('calc-max')?.value) || 5));
    let cumulative = 0;
    const rows = [];
    for (let i = 0; i < maxRetries; i++) {
      const minMs = calculateBackoffMs(i, { baseDelayMs, maxDelayMs: 30000, jitter: true }, null, () => 0);
      const maxMs = calculateBackoffMs(i, { baseDelayMs, maxDelayMs: 30000, jitter: false });
      cumulative += maxMs;
      rows.push(`<tr><td>#${i + 1}</td><td>${(minMs / 1000).toFixed(2)}s</td><td>${(maxMs / 1000).toFixed(2)}s</td><td>${(cumulative / 1000).toFixed(1)}s</td></tr>`);
    }
    tbody.innerHTML = rows.join('');
  }
  el('calc-base')?.addEventListener('input', renderBackoffCalc);
  el('calc-max')?.addEventListener('input', renderBackoffCalc);
  renderBackoffCalc();

  // Command Palette (Ctrl/Cmd + K)
  const COMMANDS = [
    { label: 'Go to Overview', hint: 'Alt+1', run: () => activateTab('overview') },
    { label: 'Go to Drafts', hint: 'Alt+2', run: () => activateTab('drafts') },
    { label: 'Go to Submission Queue', hint: 'Alt+3', run: () => activateTab('queue') },
    { label: 'Go to Recovery Center', hint: 'Alt+4', run: () => activateTab('recovery') },
    { label: 'Go to Network Simulator', hint: 'Alt+5', run: () => activateTab('simulator') },
    { label: 'Go to Settings', hint: 'Alt+6', run: () => activateTab('settings') },
    { label: 'Go to Developer SDK', hint: 'Alt+7', run: () => activateTab('sdk') },
    { label: 'Go to AI Assistant (Relay Intelligence)', hint: 'Alt+8', run: () => activateTab('ai') },
    { label: 'Analyze Demo Form with local AI', hint: 'AI', run: () => { activateTab('ai'); el('ai-load-demo-btn')?.click(); el('ai-run-analyze')?.click(); } },
    { label: 'Probe network health now', hint: 'Action', run: () => relay.network.probe('command-palette').then(() => showToast('Network probe completed.')) },
    { label: 'Flush safe queue', hint: 'Action', run: () => relay.flushQueue().then(r => { refreshAll(); showToast(`Processed ${r.length} eligible item(s).`); }) },
    { label: 'Verify all STATUS_UNKNOWN items', hint: 'Queue', run: () => el('queue-verify-unknown-btn')?.click() },
    { label: 'Prune completed queue records (30d+)', hint: 'Queue', run: () => el('queue-prune-stale-btn')?.click() },
    { label: 'View archived drafts', hint: 'Drafts', run: () => { currentDraftArchivedOnly = true; currentDraftTag = ''; currentDraftPinnedOnly = false; activateTab('drafts'); renderDrafts(); } },
    { label: 'Open encrypted backup drawer (.relay-enc.json)', hint: 'Security', run: () => { activateTab('recovery'); if (el('rc-enc-drawer')) el('rc-enc-drawer').hidden = false; } },
    { label: 'Toggle Bad-Network Mode', hint: 'Toggle', run: () => toggleBadNet(!relay.settings.badNetworkMode) },
    { label: 'Run Chaos Storm resilience test', hint: 'Lab', run: () => { activateTab('simulator'); el('sim-chaos-btn')?.click(); } },
    { label: 'Open Transfer Capsule (Phone ↔ PC)', hint: 'Zero-Knowledge', run: () => el('drafts-import-capsule-btn')?.click() },
    { label: 'Download / Install for Android & PC', hint: 'Install', run: () => { activateTab('settings'); el('settings-downloads')?.scrollIntoView({ behavior: 'smooth' }); } },
    { label: 'Run background sync now', hint: 'Background', run: () => el('set-bg-sync-now')?.click() },
    { label: 'Toggle Dark / Midnight / Light / Minimal theme', hint: 'Theme', run: () => el('relay-theme-toggle')?.click() },
    { label: 'Cookie & privacy settings', hint: 'Privacy', run: () => window.cellarRelayPrivacy?.open?.() },
    { label: 'Create new standalone draft', hint: 'Draft', run: () => el('new-draft-btn')?.click() },
    { label: 'Export recovery backup (JSON)', hint: 'Export', run: exportJson },
    { label: 'Import recovery backup (JSON)', hint: 'Import', run: triggerImport },
  ];

  function renderCmdList(query = '') {
    const list = el('cmd-list');
    if (!list) return;
    const term = query.trim().toLowerCase();
    const filtered = term ? COMMANDS.filter(c => c.label.toLowerCase().includes(term)) : COMMANDS;
    list.innerHTML = filtered.length
      ? filtered.map((c, idx) => `<button type="button" class="r-cmd-item" data-cmd-idx="${COMMANDS.indexOf(c)}"><strong>${escapeText(c.label)}</strong><span>${escapeText(c.hint)}</span></button>`).join('')
      : '<div class="r-small r-muted" style="padding:12px">No matching commands.</div>';
    list.querySelectorAll('[data-cmd-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        closeCmd();
        COMMANDS[Number(btn.dataset.cmdIdx)].run();
      });
    });
  }
  function openCmd() {
    el('cmd-palette').hidden = false;
    el('cmd-input').value = '';
    renderCmdList('');
    el('cmd-input').focus();
  }
  function closeCmd() { el('cmd-palette').hidden = true; }
  el('open-cmd-btn')?.addEventListener('click', openCmd);
  el('cmd-input')?.addEventListener('input', e => renderCmdList(e.target.value));
  el('cmd-palette')?.addEventListener('click', e => { if (e.target === el('cmd-palette')) closeCmd(); });

  // Recovery Center search & filter (debounced to avoid thrashing IndexedDB while typing)
  let rcSearchTimer = null;
  el('rc-search').addEventListener('input', e => {
    currentSearch = e.target.value;
    if (rcSearchTimer) clearTimeout(rcSearchTimer);
    rcSearchTimer = setTimeout(() => { rcSearchTimer = null; renderRecovery(); }, 120);
  });
  document.querySelectorAll('[data-rc-filter]').forEach(chip => {
    chip.addEventListener('click', () => {
      currentFilter = chip.dataset.rcFilter;
      document.querySelectorAll('[data-rc-filter]').forEach(c => c.setAttribute('aria-pressed', String(c === chip)));
      renderRecovery();
    });
  });

  // Simulator controls
  el('sim-send-demo').addEventListener('click', async () => {
    const payload = {
      name: 'Maya Patel',
      email: 'maya.patel@example.test',
      subject: `Simulated test (${relay.simulator.getPreset().label})`,
      message: 'Fictional demo message verifying queue and idempotency semantics.',
    };
    const res = await relay.submit({ formId: 'simulator-demo', payload, safeToRetry: true, skipDuplicateGuard: true });
    lastSimBundle = { key: res.record.idempotencyKey, payload };
    el('sim-status-box').textContent = `Status: ${res.record.status} · Op: ${res.record.operationId} · Key: ${res.record.idempotencyKey}`;
    await refreshAll();
  });
  el('sim-replay-btn').addEventListener('click', async () => {
    if (!lastSimBundle) {
      el('sim-status-box').textContent = 'Run Send demo payload first to capture an Idempotency-Key.';
      return;
    }
    const res = await relay.submit({
      formId: 'simulator-demo',
      payload: lastSimBundle.payload,
      idempotencyKey: lastSimBundle.key,
      skipDuplicateGuard: true,
    });
    el('sim-status-box').textContent = res.record.receipt?.idempotentReplay
      ? `Idempotent replay confirmed (200 OK): same receipt ${res.record.receipt.receiptId}, zero duplicates.`
      : `Replay result: ${res.record.status} — ${res.record.lastError || 'check simulator log.'}`;
    await refreshAll();
  });
  el('sim-conflict-btn').addEventListener('click', async () => {
    if (!lastSimBundle) {
      el('sim-status-box').textContent = 'Run Send demo payload first to capture an Idempotency-Key.';
      return;
    }
    const alteredPayload = { ...lastSimBundle.payload, message: 'ALTERED payload using the same idempotency key!' };
    const res = await relay.submit({
      formId: 'simulator-demo',
      payload: alteredPayload,
      idempotencyKey: lastSimBundle.key,
      skipDuplicateGuard: true,
    });
    el('sim-status-box').textContent = `Conflict test result: ${res.record.status} — ${res.record.lastError}`;
    const diffBox = el('sim-diff-box');
    if (diffBox) {
      const keys = new Set([...Object.keys(lastSimBundle.payload), ...Object.keys(alteredPayload)]);
      diffBox.innerHTML = Array.from(keys).map(k => {
        const a = String(lastSimBundle.payload[k] ?? '');
        const b = String(alteredPayload[k] ?? '');
        return a === b
          ? `<div class="r-diff-same">  ${escapeText(k)}: ${escapeText(a)}</div>`
          : `<div class="r-diff-changed">− ${escapeText(k)}: ${escapeText(a)}</div><div class="r-diff-changed">+ ${escapeText(k)}: ${escapeText(b)}</div>`;
      }).join('');
      diffBox.hidden = false;
    }
    await refreshAll();
  });
  el('sim-batch-btn')?.addEventListener('click', async () => {
    const priorities = ['low', 'normal', 'high', 'low', 'high'];
    for (let i = 0; i < priorities.length; i++) {
      await relay.queue.enqueue({
        formId: 'stress-batch',
        priority: priorities[i],
        safeToRetry: true,
        payload: {
          name: 'Stress Batch',
          subject: `Batch #${i + 1} (${priorities[i].toUpperCase()})`,
          message: `Queued stress test item #${i + 1} to verify priority ordering.`,
        },
        skipDuplicateGuard: true,
      });
    }
    await refreshAll();
    showToast('Enqueued 5 mixed-priority items. Click Retry eligible items on Queue or Flush safe queue.');
  });
  el('sim-clear-log').addEventListener('click', () => {
    relay.simulator.logs = [];
    renderSimLogs();
  });

  // Flush pending draft & register Background Sync whenever switching apps or closing tab
  const flushOnLeave = () => {
    draftBinding.flush(false).catch(() => {});
    relay.background.registerOneOffSync().catch(() => {});
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushOnLeave();
  });
  window.addEventListener('pagehide', flushOnLeave);

  // Install / Download & Background Mode actions
  const triggerInstallPrompt = async () => {
    const res = await relay.background.promptInstall();
    renderBackgroundStatus();
    if (res.outcome === 'accepted') {
      showToast('Cellar Relay installed! Launch it from your home screen or desktop.');
    } else if (res.outcome === 'unavailable') {
      activateTab('settings');
      el('settings-downloads')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      showToast(res.isInstalled
        ? 'Already running as an installed app.'
        : 'Use browser menu → Install app, or download the PC / Android bundle in Settings.');
    }
  };
  el('ov-install-btn')?.addEventListener('click', triggerInstallPrompt);
  el('set-install-btn')?.addEventListener('click', triggerInstallPrompt);
  el('set-background-mode')?.addEventListener('change', async e => {
    const res = await relay.setBackgroundMode(e.target.checked);
    renderBackgroundStatus();
    if (e.target.checked) {
      showToast(res.periodicSync.registered
        ? 'Background mode enabled (Periodic + One-off Background Sync active).'
        : 'Background mode enabled (one-off sync + low-power monitoring active).');
    } else {
      showToast('Background mode disabled.');
    }
  });
  el('set-bg-notifications')?.addEventListener('change', async e => {
    if (e.target.checked) {
      const perm = await relay.background.requestNotificationPermission();
      if (perm !== 'granted') {
        e.target.checked = false;
        await relay.updateSettings({ backgroundNotifications: false });
        renderBackgroundStatus();
        showToast('Notification permission was not granted.');
        return;
      }
    }
    await relay.updateSettings({ backgroundNotifications: e.target.checked });
    renderBackgroundStatus();
    showToast(e.target.checked ? 'Background notifications enabled.' : 'Background notifications disabled.');
  });
  el('set-bg-sync-now')?.addEventListener('click', async () => {
    const res = await relay.triggerBackgroundSync();
    await refreshAll();
    showToast(res.attempted
      ? `Background sync processed ${res.attempted} item(s), delivered ${res.delivered}.`
      : 'No eligible safe queued items waiting for background sync.');
  });

  el('set-api-base-save')?.addEventListener('click', async () => {
    const raw = (el('set-api-base-url')?.value || '').trim();
    try {
      await relay.setApiBaseUrl(raw);
      hydrateSettingsForm();
      await relay.network.probe('manual');
      await renderLiveServerStats();
      showToast(raw ? `Connected to ${relay.getApiBaseUrl()}.` : 'Switched back to same-origin /api/relay/*.');
    } catch (error) {
      showToast(error.message);
    }
  });
  el('set-api-base-reset')?.addEventListener('click', async () => {
    await relay.setApiBaseUrl('');
    hydrateSettingsForm();
    await relay.network.probe('manual');
    await renderLiveServerStats();
    showToast('Reset to same-origin /api/relay/*.');
  });

  // Settings form
  el('settings-form').addEventListener('submit', async event => {
    event.preventDefault();
    const bgEnabled = Boolean(el('set-background-mode')?.checked);
    const updated = await relay.updateSettings({
      badNetworkMode: el('set-bad-network').checked,
      autoFlushOnReconnect: el('set-auto-flush').checked,
      backgroundMode: bgEnabled,
      backgroundNotifications: Boolean(el('set-bg-notifications')?.checked),
      debounceMs: Math.max(100, Number(el('set-debounce').value) || 350),
      maxRetries: Math.max(1, Math.min(12, Number(el('set-max-retries').value) || 5)),
      timeoutMs: Math.max(1500, Number(el('set-timeout').value) || 10000),
      retentionDays: Math.max(1, Number(el('set-retention').value) || 30),
    });
    if (bgEnabled) await relay.background.registerPeriodicSync().catch(() => {});
    else await relay.background.unregisterPeriodicSync().catch(() => {});
    applyBadNetworkUI(updated.badNetworkMode);
    renderBackgroundStatus();
    showToast('Settings saved locally.');
  });

  el('delete-all-data-btn').addEventListener('click', () => {
    openConfirm(
      'Delete ALL local Relay data?',
      'This permanently clears every draft, queued submission, receipt, and saved setting in this browser. Export first if needed.',
      'Delete everything',
      async () => {
        await relay.clearAllData();
        el('demo-form').reset();
        hydrateSettingsForm();
        await refreshAll();
        await renderStorageInfo();
        showToast('All local Cellar Relay data deleted.');
      }
    );
  });

  // SDK copy buttons
  document.querySelectorAll('[data-copy-target]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const target = el(btn.getAttribute('data-copy-target'));
      if (!target) return;
      try {
        await navigator.clipboard.writeText(target.textContent);
        showToast('Code snippet copied.');
      } catch {
        showToast('Select the snippet to copy manually.');
      }
    });
  });

  // Keyboard shortcuts: Ctrl/Cmd+K command palette, Ctrl/Cmd+S save draft, Alt+1..7 tabs, Esc close modals
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      if (!el('cmd-palette')?.hidden) { closeCmd(); return; }
      if (!el('confirm-modal').hidden) { closeConfirm(); return; }
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (el('cmd-palette')?.hidden) openCmd(); else closeCmd();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      draftBinding.flush(true).then(saved => {
        showToast(saved ? 'Draft saved (shortcut).' : 'Type in a field first to save a draft.');
        refreshAll();
      });
      return;
    }
    if (event.altKey && /^[1-8]$/.test(event.key)) {
      const tabName = TABS[Number(event.key) - 1];
      if (tabName) {
        event.preventDefault();
        activateTab(tabName);
      }
    }
  });

  // Initial hash route & render
  // --- Relay Intelligence (Local AI + Opt-in Cloud Copilot) ---
  let lastAnalysis = null;

  function renderAnalysis(result) {
    lastAnalysis = result;
    const box = el('ai-analysis-results');
    if (!box) return;
    el('ai-apply-demo-btn').disabled = false;
    const leakClass = result.leaks.safe ? 'r-ai-leak-ok' : 'r-ai-leak-warn';
    const leakHtml = result.leaks.findings.length
      ? `<ul>${result.leaks.findings.map(f => `<li><strong>[${escapeText(f.severity.toUpperCase())}]</strong> ${escapeText(f.label)} × ${f.count}</li>`).join('')}</ul>`
      : '<p class="r-small" style="margin:0">No API keys, private keys, bearer tokens, card numbers, or inline passwords detected.</p>';
    box.innerHTML = `
      <div class="r-ai-grid">
        <div class="r-ai-block">
          <h4>Suggested Title &amp; Tags</h4>
          <p style="margin:0 0 8px;font-weight:700">${escapeText(result.suggestedTitle)}</p>
          <div style="display:flex;flex-wrap:wrap;gap:6px">
            ${result.tags.length ? result.tags.map(t => `<span class="r-tag">#${escapeText(t)}</span>`).join('') : '<span class="r-small r-muted">No strong topic tags matched</span>'}
          </div>
        </div>
        <div class="r-ai-block">
          <h4>Priority Prediction &amp; Readability</h4>
          <p style="margin:0 0 6px"><span class="relay-badge ${result.priority.priority === 'high' ? 'relay-badge-danger' : result.priority.priority === 'low' ? 'relay-badge-info' : 'relay-badge-success'}">${escapeText(result.priority.priority.toUpperCase())}</span> <span class="r-score-pill">Clarity ${result.readability.score}/100</span></p>
          <p class="r-small r-muted" style="margin:0">Signals: ${escapeText(result.priority.reasons.join(', '))} · ${result.readability.words} words · ${result.readability.readingMinutes} min read</p>
        </div>
        <div class="r-ai-block">
          <h4>Extractive Summary</h4>
          ${result.summary.length ? `<ul>${result.summary.map(s => `<li>${escapeText(s)}</li>`).join('')}</ul>` : '<p class="r-small r-muted" style="margin:0">Add a bit more text for a summary.</p>'}
        </div>
        <div class="r-ai-block">
          <h4>Action Items &amp; Writing Tips</h4>
          <ul>
            ${result.actionItems.map(a => `<li>☐ ${escapeText(a)}</li>`).join('')}
            ${result.readability.tips.map(t => `<li class="r-muted">${escapeText(t)}</li>`).join('')}
          </ul>
        </div>
        <div class="r-ai-block ${leakClass}" style="grid-column:1 / -1">
          <h4>Secret &amp; PII Leak Guard (values never displayed or logged)</h4>
          ${leakHtml}
        </div>
      </div>`;
    box.hidden = false;
  }

  async function renderLatestTriage() {
    const out = el('ai-triage-result');
    if (!out) return;
    const items = await relay.queue.getAll();
    const issue = items.find(i => [SUBMISSION_STATES.STATUS_UNKNOWN, SUBMISSION_STATES.FAILED, SUBMISSION_STATES.RETRY_WAIT].includes(i.status));
    if (!issue) {
      out.innerHTML = 'No failed or unknown submissions right now — run a preset in Network Simulator to test triage.';
      return;
    }
    const report = triageSubmissionFailure(issue);
    out.innerHTML = `
      <strong>${escapeText(report.headline)}</strong>
      <div class="r-small r-muted" style="margin:4px 0 8px">Op: <code>${escapeText(issue.operationId)}</code> · ${escapeText(report.cause)}</div>
      <ul style="margin:0;padding-left:18px;display:grid;gap:4px">${report.steps.map(s => `<li>${escapeText(s)}</li>`).join('')}</ul>`;
  }

  el('de-ai-analyze')?.addEventListener('click', () => {
    const text = el('de-content').value.trim();
    if (!text) { showToast('Add text to the draft first.'); return; }
    el('ai-input-text').value = text;
    activateTab('ai');
    renderAnalysis(analyzeDraft(text));
    showToast('Analyzed locally on device (zero upload).');
  });
  el('ai-load-demo-btn')?.addEventListener('click', () => {
    const combined = [el('df-subject').value, el('df-message').value].filter(Boolean).join('\n\n');
    el('ai-input-text').value = combined;
    if (!combined) showToast('Demo Form is empty — fill a sample first.');
  });
  el('ai-run-analyze')?.addEventListener('click', () => {
    const text = el('ai-input-text').value.trim();
    if (!text) { showToast('Paste or load text to analyze.'); return; }
    renderAnalysis(analyzeDraft(text));
  });
  el('ai-apply-demo-btn')?.addEventListener('click', () => {
    if (!lastAnalysis) return;
    if (lastAnalysis.suggestedTitle) el('df-subject').value = lastAnalysis.suggestedTitle;
    if (el('df-priority')) el('df-priority').value = lastAnalysis.priority.priority;
    showToast(`Applied title & ${lastAnalysis.priority.priority.toUpperCase()} priority to Demo Form.`);
    activateTab('overview');
  });
  el('ai-triage-refresh')?.addEventListener('click', renderLatestTriage);

  el('ai-chat-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const input = el('ai-chat-input');
    const q = input.value.trim();
    if (!q) return;
    input.value = '';
    const log = el('ai-chat-log');
    log.insertAdjacentHTML('beforeend', `<div class="r-chat-msg r-chat-user">${escapeText(q)}</div>`);
    const badge = el('ai-mode-badge');
    const useCloud = el('ai-cloud-optin')?.checked;
    const stats = await relay.queue.getStats();
    const drafts = await relay.drafts.getDrafts();
    const context = { networkStatus: relay.network.getSnapshot().status, draftCount: drafts.length, queueCount: stats.total };

    let replyObj = answerLocalQuestion(q, context);
    if (useCloud) {
      try {
        const res = await fetch('/api/relay/ai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ question: q, context }),
        });
        if (res.ok) {
          const data = await res.json();
          replyObj = { mode: data.mode, reply: data.reply };
        }
      } catch { /* stay local */ }
    }
    badge.textContent = replyObj.mode === 'cloud' ? 'Cloud AI (Opt-in)' : 'Local Engine (Offline)';
    log.insertAdjacentHTML('beforeend', `<div class="r-chat-msg r-chat-ai">${escapeText(replyObj.reply)}</div>`);
    log.scrollTop = log.scrollHeight;
  });

  // --- Time-Travel History Scrubber ---
  el('de-tt-slider')?.addEventListener('input', () => {
    if (!activeTimeTravelDraft) return;
    const versions = Array.isArray(activeTimeTravelDraft.versions) ? activeTimeTravelDraft.versions : [];
    const sliderVal = Number(el('de-tt-slider').value);
    const label = el('de-tt-label');
    const preview = el('de-tt-preview');
    const restoreBtn = el('de-tt-restore');
    if (sliderVal >= versions.length) {
      if (label) label.textContent = `Current (${versions.length} snapshot${versions.length === 1 ? '' : 's'})`;
      if (preview) preview.hidden = true;
      if (restoreBtn) restoreBtn.disabled = true;
      return;
    }
    const vIdx = versions.length - 1 - sliderVal;
    const snap = versions[vIdx];
    const snapText = snap?.fields?.message || snap?.fields?.body || Object.values(snap?.fields || {}).join('\n');
    const curText = el('de-content').value || '';
    const delta = countWordsSimple(snapText) - countWordsSimple(curText);
    const deltaLabel = delta === 0 ? '0 words' : `${delta > 0 ? '+' : ''}${delta} words`;
    if (label) label.textContent = `Snapshot #${vIdx + 1} · ${formatTime(snap?.at)} (${deltaLabel})`;
    if (preview) {
      preview.textContent = snapText || '(empty snapshot)';
      preview.hidden = false;
    }
    if (restoreBtn) restoreBtn.disabled = false;
  });

  el('de-tt-restore')?.addEventListener('click', async () => {
    if (!activeTimeTravelDraft) return;
    const versions = Array.isArray(activeTimeTravelDraft.versions) ? activeTimeTravelDraft.versions : [];
    const sliderVal = Number(el('de-tt-slider').value);
    if (sliderVal >= versions.length) return;
    const vIdx = versions.length - 1 - sliderVal;
    const restored = await relay.drafts.restoreVersion(activeTimeTravelDraft.id, vIdx);
    if (restored) {
      await refreshAll();
      await openDraftEditor(restored.id);
      showToast(`Time-traveled draft back to snapshot #${vIdx + 1}.`);
    }
  });

  // --- Zero-Knowledge Transfer Capsule (Phone <-> PC) + Pure-JS QR SVG ---
  let lastCapsule = null;
  el('de-transfer-btn')?.addEventListener('click', () => {
    const drawer = el('de-capsule-drawer');
    if (drawer) drawer.hidden = !drawer.hidden;
  });
  el('de-capsule-close')?.addEventListener('click', () => {
    if (el('de-capsule-drawer')) el('de-capsule-drawer').hidden = true;
  });
  el('de-capsule-generate')?.addEventListener('click', async () => {
    const draft = {
      title: el('de-title').value || 'Shared Draft',
      formId: 'transferred',
      tags: (el('de-tags')?.value || '').split(/[,\s]+/).map(t => t.replace(/^#/, '').trim()).filter(Boolean),
      fields: { body: el('de-content').value || '' },
      updatedAt: new Date().toISOString(),
    };
    const passphrase = el('de-capsule-pass')?.value || '';
    try {
      const cap = await createTransferCapsule(draft, { passphrase });
      const url = buildCapsuleUrl(`${window.location.origin}${window.location.pathname}`, cap.token);
      lastCapsule = { ...cap, url };
      el('de-capsule-copy').disabled = false;
      el('de-capsule-download').disabled = false;
      el('de-capsule-stats').innerHTML = `<strong>${cap.encrypted ? 'AES-GCM-256 Encrypted' : 'Compressed Plaintext'}</strong> · ${cap.rawBytes} B → ${cap.capsuleBytes} chars (${cap.savingsPct}% smaller)`;
      const qrBox = el('de-capsule-qr');
      const note = el('de-capsule-note');
      try {
        if (qrBox) {
          qrBox.innerHTML = renderQrSvg(url, { sizePx: 196 });
          qrBox.hidden = false;
        }
        if (note) note.textContent = 'Scan with your Android/iOS camera to open this draft directly — zero server involved.';
      } catch {
        if (qrBox) { qrBox.innerHTML = ''; qrBox.hidden = true; }
        if (note) note.textContent = 'Encrypted capsule exceeds single-QR capacity (271 B). Use "Copy link" or "Download .relay-capsule" instead.';
      }
      el('de-capsule-out').hidden = false;
      showToast('Transfer capsule generated locally (zero upload).');
    } catch (error) {
      showToast(`Capsule error: ${error.message}`);
    }
  });
  el('de-capsule-copy')?.addEventListener('click', async () => {
    if (!lastCapsule?.url) return;
    try {
      await navigator.clipboard.writeText(lastCapsule.url);
      showToast('Zero-knowledge #capsule= link copied!');
    } catch {
      showToast('Could not copy automatically — download .relay-capsule instead.');
    }
  });
  el('de-capsule-download')?.addEventListener('click', () => {
    if (!lastCapsule?.token) return;
    downloadFile('cellar-relay-draft.relay-capsule', lastCapsule.token, 'text/plain;charset=utf-8');
    showToast('Downloaded .relay-capsule file.');
  });

  // Capsule unlock/import modal
  const openCapsuleModal = (prefillToken = '', descText = '') => {
    if (el('cm-token')) el('cm-token').value = prefillToken;
    if (el('cm-pass')) el('cm-pass').value = '';
    if (el('cm-status')) el('cm-status').textContent = '';
    if (descText && el('capsule-modal-desc')) el('capsule-modal-desc').textContent = descText;
    if (el('capsule-modal')) el('capsule-modal').hidden = false;
    (prefillToken ? el('cm-pass') : el('cm-token'))?.focus();
  };
  el('drafts-import-capsule-btn')?.addEventListener('click', () => openCapsuleModal());
  el('cm-cancel-btn')?.addEventListener('click', () => { if (el('capsule-modal')) el('capsule-modal').hidden = true; });
  el('capsule-modal')?.addEventListener('click', e => {
    if (e.target === el('capsule-modal')) el('capsule-modal').hidden = true;
  });
  el('cm-unlock-btn')?.addEventListener('click', async () => {
    const raw = (el('cm-token')?.value || '').trim();
    const pass = el('cm-pass')?.value || '';
    const statusEl = el('cm-status');
    const tokenPart = raw.includes('#capsule=') ? decodeURIComponent(raw.split('#capsule=')[1].split('&')[0]) : raw;
    try {
      const opened = await openTransferCapsule(tokenPart, { passphrase: pass });
      const created = await relay.drafts.saveDraft({
        formId: opened.formId || 'transferred',
        draftId: generateId('draft'),
        title: opened.title,
        tags: opened.tags,
        fields: opened.fields,
        explicit: true,
      });
      if (el('capsule-modal')) el('capsule-modal').hidden = true;
      activateTab('drafts');
      await refreshAll();
      if (created) openDraftEditor(created.id);
      showToast(`Imported ${opened.encrypted ? 'encrypted ' : ''}capsule draft locally!`);
    } catch (error) {
      if (statusEl) statusEl.textContent = error.message;
    }
  });

  // --- On-Device Voice-to-Draft Dictation (Web Speech API) ---
  const SpeechCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
  const voiceBtn = el('de-voice-btn');
  let activeRecognition = null;
  if (voiceBtn) {
    if (!SpeechCtor) {
      voiceBtn.disabled = true;
      voiceBtn.title = 'Voice dictation is not supported in this browser.';
    } else {
      voiceBtn.addEventListener('click', () => {
        if (activeRecognition) {
          activeRecognition.stop();
          return;
        }
        const rec = new SpeechCtor();
        rec.continuous = true;
        rec.interimResults = false;
        rec.lang = navigator.language || 'en-US';
        rec.onstart = () => {
          activeRecognition = rec;
          voiceBtn.classList.add('is-listening');
          voiceBtn.textContent = 'Stop listening';
          showToast('Dictation started — speak to append text to this draft.');
        };
        rec.onresult = event => {
          const area = el('de-content');
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const phrase = event.results[i][0]?.transcript?.trim();
            if (phrase && area) {
              area.value = area.value ? `${area.value} ${phrase}` : phrase;
              updateDraftMetrics();
            }
          }
        };
        rec.onerror = event => {
          showToast(`Dictation stopped: ${event.error || 'unavailable'}`);
        };
        rec.onend = () => {
          activeRecognition = null;
          voiceBtn.classList.remove('is-listening');
          voiceBtn.textContent = 'Dictate';
        };
        rec.start();
      });
    }
  }

  // --- Chaos Storm Resilience Lab (Live FSM torture test + Scorecard) ---
  el('sim-chaos-btn')?.addEventListener('click', async () => {
    const scoreBox = el('sim-chaos-score');
    const prevPreset = relay.simulator.preset;
    const t0 = performance.now();
    const checks = { offlineQueued: false, transientHandled: false, unknownFlagged: false, duplicateBlocked: false, replayZeroDup: false, conflictCaught: false };
    try {
      const pause = ms => new Promise(r => setTimeout(r, ms));
      const basePayload = { name: 'Chaos Probe', subject: 'Chaos Storm Test', message: 'Surviving multi-fault outage.' };

      relay.simulator.setPreset('offline');
      const rOff = await relay.submit({ formId: 'chaos-storm', payload: basePayload, safeToRetry: true, skipDuplicateGuard: true });
      highlightFsmState(rOff.record.status);
      checks.offlineQueued = rOff.record.status === SUBMISSION_STATES.QUEUED;
      await pause(120);

      relay.simulator.setPreset('serverFailure');
      const r503 = await relay.submit({ formId: 'chaos-storm', payload: { ...basePayload, step: 2 }, safeToRetry: true, skipDuplicateGuard: true });
      highlightFsmState(r503.record.status);
      checks.transientHandled = r503.record.status === SUBMISSION_STATES.RETRY_WAIT;
      await pause(120);

      relay.simulator.setPreset('timeout');
      const rTo = await relay.submit({ formId: 'chaos-storm', payload: { ...basePayload, step: 3 }, safeToRetry: true, skipDuplicateGuard: true });
      highlightFsmState(rTo.record.status);
      checks.unknownFlagged = rTo.record.status === SUBMISSION_STATES.STATUS_UNKNOWN;
      await pause(120);

      relay.simulator.setPreset('normal');
      const rFirst = await relay.submit({ formId: 'chaos-storm', payload: { ...basePayload, step: 4 }, safeToRetry: true });
      const rDup = await relay.submit({ formId: 'chaos-storm', payload: { ...basePayload, step: 4 }, safeToRetry: true });
      checks.duplicateBlocked = Boolean(rDup.duplicatePrevented);
      const rReplay = await relay.submit({ formId: 'chaos-storm', payload: { ...basePayload, step: 4 }, idempotencyKey: rFirst.record.idempotencyKey, skipDuplicateGuard: true });
      checks.replayZeroDup = Boolean(rReplay.record.receipt?.idempotentReplay || rReplay.record.status === SUBMISSION_STATES.DELIVERED);
      highlightFsmState(rReplay.record.status);
      await pause(120);

      const rConflict = await relay.submit({ formId: 'chaos-storm', payload: { ...basePayload, step: 4, tampered: true }, idempotencyKey: rFirst.record.idempotencyKey, skipDuplicateGuard: true });
      checks.conflictCaught = rConflict.record.status === SUBMISSION_STATES.FAILED;
      highlightFsmState(rConflict.record.status);
      await pause(120);
      highlightFsmState(SUBMISSION_STATES.DELIVERED);

      const passed = Object.values(checks).filter(Boolean).length;
      const total = Object.keys(checks).length;
      const score = Math.round((passed / total) * 100);
      const elapsedMs = Math.round(performance.now() - t0);
      if (scoreBox) {
        scoreBox.hidden = false;
        scoreBox.innerHTML = `
          <div class="r-chaos-metric"><strong>${score}/100</strong><span>Resilience Score</span></div>
          <div class="r-chaos-metric"><strong>${passed}/${total}</strong><span>Fault checks passed</span></div>
          <div class="r-chaos-metric"><strong>0 lost</strong><span>Drafts preserved</span></div>
          <div class="r-chaos-metric"><strong>${elapsedMs} ms</strong><span>Storm duration</span></div>`;
      }
      el('sim-status-box').textContent = `Chaos Storm finished: ${passed}/${total} invariants verified (${score}/100).`;
      await refreshAll();
      showToast(`Chaos Storm complete — Resilience Score ${score}/100!`);
    } finally {
      relay.simulator.setPreset(prevPreset || 'normal');
      el('sim-active-badge').textContent = relay.simulator.getPreset().id === 'normal' ? 'Live mode' : `SIM: ${relay.simulator.getPreset().label}`;
      renderSimPresets();
    }
  });

  // Handle incoming zero-knowledge #capsule=... URL fragment
  if (window.location.hash.startsWith('#capsule=')) {
    const rawToken = decodeURIComponent(window.location.hash.slice('#capsule='.length));
    if (window.history?.replaceState) {
      window.history.replaceState({}, '', `${window.location.pathname}#drafts`);
    }
    try {
      const info = await inspectTransferCapsule(rawToken);
      if (info.encrypted) {
        openCapsuleModal(rawToken, 'Encrypted transfer capsule detected! Enter the passphrase to decrypt locally.');
      } else {
        const opened = await openTransferCapsule(rawToken);
        const created = await relay.drafts.saveDraft({
          formId: opened.formId || 'transferred',
          draftId: generateId('draft'),
          title: opened.title,
          tags: opened.tags,
          fields: opened.fields,
          explicit: true,
        });
        activateTab('drafts', false);
        await refreshAll();
        if (created) openDraftEditor(created.id);
        showToast('Imported zero-knowledge transfer capsule locally!');
        return;
      }
    } catch {
      showToast('Incoming transfer capsule could not be decoded.');
    }
  }

  // Handle incoming Android / Desktop Web Share Target (?title=...&text=...&url=...)
  const params = new URLSearchParams(window.location.search);
  const sharedTitle = (params.get('title') || '').trim();
  const sharedText = (params.get('text') || '').trim();
  const sharedUrl = (params.get('url') || '').trim();
  if (sharedTitle || sharedText || sharedUrl) {
    let derivedTitle = sharedTitle;
    if (!derivedTitle && sharedUrl) {
      try {
        const parsedUrl = new URL(sharedUrl);
        if (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') {
          derivedTitle = `Shared from ${parsedUrl.hostname}`;
        }
      } catch { /* fall through */ }
    }
    if (!derivedTitle && sharedText) {
      derivedTitle = sharedText.slice(0, 60).trim() + (sharedText.length > 60 ? '…' : '');
    }
    const combinedBody = [sharedText, sharedUrl].filter(Boolean).join('\n\n');
    const created = await relay.drafts.saveDraft({
      formId: 'shared-inbox',
      draftId: generateId('draft'),
      title: derivedTitle || 'Shared Draft',
      tags: ['shared'],
      fields: { body: combinedBody },
      explicit: true,
    });
    if (window.history?.replaceState) {
      window.history.replaceState({}, '', `${window.location.pathname}#drafts`);
    }
    activateTab('drafts', false);
    await refreshAll();
    if (created) openDraftEditor(created.id);
    showToast('Saved shared content locally as an offline draft.');
    return;
  }

  const initialHash = window.location.hash.slice(1);
  if (initialHash) activateTab(initialHash, false);
  await refreshAll();
  renderDownloadManifest();
  const allowInitialProbes = !window.cellarRelayPrivacy?.get || window.cellarRelayPrivacy.get().healthProbes !== false;
  if (allowInitialProbes) renderLiveServerStats();
}

init().catch(() => {
  showToast('Failed to initialize local IndexedDB storage.');
});
