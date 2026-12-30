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
function activateTab(name, updateHash = true) {
  const target = TABS.includes(name) ? name : 'overview';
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
  if (target === 'settings') renderStorageInfo();
  if (target === 'drafts') renderDrafts();
  if (target === 'queue') renderQueue();
  if (target === 'recovery') renderRecovery();
  if (target === 'ai') renderLatestTriage();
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

async function renderDrafts() {
  const container = el('drafts-list');
  const drafts = await relay.drafts.getDrafts();
  if (!drafts.length) {
    container.innerHTML = '<div class="relay-empty">No saved drafts yet. Type in the Demo Form on Overview or click <strong>New standalone draft</strong>.</div>';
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
          <button type="button" class="relay-btn relay-btn-sm" data-draft-restore="${escapeText(draft.id)}">Restore to demo</button>
          ${Array.isArray(draft.versions) && draft.versions.length ? `<button type="button" class="relay-btn relay-btn-sm" data-draft-undo="${escapeText(draft.id)}">Revert previous</button>` : ''}
          <button type="button" class="relay-btn relay-btn-sm" data-draft-txt="${escapeText(draft.id)}">Export TXT</button>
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
  el('de-content').value = draft.fields?.message || draft.fields?.body || Object.values(draft.fields || {}).join('\n');
  el('draft-editor-title').textContent = `Edit: ${draft.title}`;
  el('de-edit-wrap').hidden = false;
  el('de-preview-box').hidden = true;
  el('de-preview-toggle').textContent = 'Preview';
  updateDraftMetrics();
  el('draft-editor-card').hidden = false;
  el('de-content').focus();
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
  const entries = await relay.recovery.listEntries({ query: currentSearch, filter: currentFilter });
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
  const usage = await relay.getStorageUsage();
  el('storage-kind-badge').textContent = usage.kind === 'indexeddb' ? 'IndexedDB' : 'Memory fallback';
  const kb = (usage.usage / 1024).toFixed(1);
  const quotaText = usage.quota ? `${(usage.quota / (1024 * 1024)).toFixed(0)} MiB estimated quota` : 'quota reported by browser policy';
  el('storage-usage-text').textContent = `Approximate usage: ${kb} KiB (${quotaText}). Persistent storage permission: ${usage.persistent ? 'granted' : 'default/best-effort'}.`;
}

async function refreshAll() {
  await refreshCounts();
  renderDrafts();
  renderQueue();
  renderRecovery();
  renderSimLogs();
}

function hydrateSettingsForm() {
  const s = relay.settings;
  el('set-bad-network').checked = Boolean(s.badNetworkMode);
  el('set-auto-flush').checked = Boolean(s.autoFlushOnReconnect);
  el('set-debounce').value = s.debounceMs;
  el('set-max-retries').value = s.maxRetries;
  el('set-timeout').value = s.timeoutMs;
  el('set-retention').value = s.retentionDays;
  applyBadNetworkUI(s.badNetworkMode);
}

async function init() {
  await relay.init();
  hydrateSettingsForm();
  renderSimPresets();
  renderSimLogs();

  relay.onNetworkChange(renderNetworkUI);
  relay.onQueueChange(() => refreshAll());
  relay.onDraftChange(() => refreshAll());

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
    await relay.drafts.saveDraft({
      formId: 'standalone',
      draftId: id,
      title: el('de-title').value,
      fields: { body: el('de-content').value },
      explicit: true,
    });
    showToast('Draft saved locally.');
    await refreshAll();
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

  el('queue-retry-failed-btn')?.addEventListener('click', async () => {
    const items = await relay.queue.getAll();
    const failed = items.filter(i => i.status === SUBMISSION_STATES.FAILED);
    if (!failed.length) { showToast('No failed items to retry.'); return; }
    for (const item of failed) await relay.queue.manualRetry(item.id);
    await refreshAll();
    showToast(`Retried ${failed.length} failed item(s).`);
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
    { label: 'Toggle Bad-Network Mode', hint: 'Toggle', run: () => toggleBadNet(!relay.settings.badNetworkMode) },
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

  // Recovery Center search & filter
  el('rc-search').addEventListener('input', e => {
    currentSearch = e.target.value;
    renderRecovery();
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

  // Settings form
  el('settings-form').addEventListener('submit', async event => {
    event.preventDefault();
    const updated = await relay.updateSettings({
      badNetworkMode: el('set-bad-network').checked,
      autoFlushOnReconnect: el('set-auto-flush').checked,
      debounceMs: Math.max(100, Number(el('set-debounce').value) || 350),
      maxRetries: Math.max(1, Math.min(12, Number(el('set-max-retries').value) || 5)),
      timeoutMs: Math.max(1500, Number(el('set-timeout').value) || 10000),
      retentionDays: Math.max(1, Number(el('set-retention').value) || 30),
    });
    applyBadNetworkUI(updated.badNetworkMode);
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

  const initialHash = window.location.hash.slice(1);
  if (initialHash) activateTab(initialHash, false);
  await refreshAll();
}

init().catch(() => {
  showToast('Failed to initialize local IndexedDB storage.');
});
