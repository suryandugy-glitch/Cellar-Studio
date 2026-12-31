import { CellarRelay } from './relay/relay-client.js';

const relay = new CellarRelay({
  applicationId: 'cellar-relay-landing-demo',
  endpoint: '/api/relay/submit',
  statusEndpoint: '/api/relay/status',
  healthEndpoint: '/api/relay/health',
});

// Register PWA service worker safely
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./relay-sw.js').catch(() => {});
  });
}

// Wire Android & PC install buttons with real beforeinstallprompt support
const installAndroidBtn = document.getElementById('landing-install-android');
const installPcBtn = document.getElementById('landing-install-pc');
const installStatus = document.getElementById('landing-install-status');

const updateInstallButtons = () => {
  const caps = relay.background.getCapabilities();
  if (caps.isInstalled) {
    if (installAndroidBtn) installAndroidBtn.textContent = 'App Installed';
    if (installPcBtn) installPcBtn.textContent = 'App Installed';
    if (installStatus) installStatus.textContent = 'Cellar Relay is already installed on this device.';
  } else if (caps.canInstall) {
    if (installStatus) installStatus.textContent = 'Ready for one-tap install on this device.';
  }
};
relay.background.onChange(updateInstallButtons);

const handleInstallClick = async () => {
  const res = await relay.background.promptInstall();
  if (res.outcome === 'accepted') {
    if (installStatus) installStatus.textContent = 'Installed! Open Relay from your home screen or desktop.';
  } else if (res.outcome === 'unavailable') {
    if (installStatus) {
      installStatus.textContent = res.isInstalled
        ? 'Already installed in standalone mode.'
        : 'Use browser menu → Install app / Add to Home screen, or download the offline bundle below.';
    }
  }
  updateInstallButtons();
};
installAndroidBtn?.addEventListener('click', handleInstallClick);
installPcBtn?.addEventListener('click', handleInstallClick);

// Honor privacy center healthProbes preference
window.addEventListener('relay-privacy-changed', event => {
  const allowProbes = event.detail?.healthProbes !== false;
  relay.network.options.enableBackgroundProbes = allowProbes;
  if (allowProbes) relay.network._scheduleNextProbe();
  else if (relay.network.timerId) {
    clearTimeout(relay.network.timerId);
    relay.network.timerId = null;
  }
});

const netPill = document.getElementById('landing-net-pill');
const netLabel = document.getElementById('landing-net-label');
const simBadge = document.getElementById('landing-sim-badge');
const form = document.getElementById('landing-demo-form');
const offlineToggle = document.getElementById('ld-offline-toggle');
const saveBtn = document.getElementById('ld-save-draft');
const dupBtn = document.getElementById('ld-duplicate-btn');
const draftStatus = document.getElementById('ld-draft-status');
const resultBox = document.getElementById('ld-result');

let lastKeyBundle = null;

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return 'just now';
  }
}

relay.queue.setTransportInterceptor(relay.simulator.createInterceptor());

relay.onNetworkChange(snapshot => {
  if (!netPill || !netLabel) return;
  netPill.setAttribute('data-net-color', snapshot.color);
  netLabel.textContent = snapshot.simulated ? `${snapshot.label} (sim)` : snapshot.label;
  const sigWrap = document.getElementById('landing-signal-wrap');
  const sigCap = document.getElementById('landing-signal-caption');
  if (sigWrap) sigWrap.setAttribute('data-flow-state', snapshot.status);
  if (sigCap) {
    sigCap.textContent = snapshot.status === 'offline'
      ? 'OFFLINE · DRAFTS & QUEUE HELD LOCALLY'
      : snapshot.status === 'reconnecting'
        ? 'RECONNECTING · PREPARING SAFE FLUSH'
        : snapshot.status === 'unstable' || snapshot.status === 'slow'
          ? 'DEGRADED LINK · BACKOFF & RETRIES ARMED'
          : 'LIVE CONTINUITY · IDEMPOTENT DISPATCH';
  }
});

netPill?.addEventListener('click', () => {
  netLabel.textContent = 'Checking…';
  relay.network.probe('manual').catch(() => {});
});

offlineToggle?.addEventListener('change', () => {
  const isOffline = offlineToggle.checked;
  relay.simulator.setPreset(isOffline ? 'offline' : 'normal');
  simBadge.textContent = isOffline ? 'Simulated offline' : 'Live mode';
  resultBox.textContent = isOffline
    ? 'Simulated offline mode enabled. Submitting now saves the request safely to your local IndexedDB queue.'
    : 'Back to live mode. Click Submit safely or open Relay App to flush queued items.';
});

async function start() {
  await relay.init();
  const binding = relay.enableDraftRecovery('landing-demo-form', {
    onSaved: (draft, error) => {
      if (error) {
        draftStatus.textContent = `Save error: ${error.message}`;
        return;
      }
      draftStatus.textContent = draft ? `Saved locally at ${formatTime(draft.updatedAt)}` : 'Draft cleared';
    },
    onRestored: draft => {
      draftStatus.textContent = `Restored draft from ${formatTime(draft.updatedAt)}`;
      resultBox.textContent = 'Draft recovered automatically from IndexedDB after refresh.';
    },
  });

  saveBtn?.addEventListener('click', async () => {
    const saved = await binding.flush(true);
    resultBox.textContent = saved
      ? `Draft saved explicitly at ${formatTime(saved.updatedAt)}. Try refreshing the page.`
      : 'Type a name or message first to save a draft.';
  });

  form?.addEventListener('submit', async event => {
    event.preventDefault();
    const name = document.getElementById('ld-name').value.trim();
    const message = document.getElementById('ld-message').value.trim();
    if (!name && !message) {
      resultBox.textContent = 'Please enter a fictional name or message before submitting.';
      return;
    }
    const payload = { name: name || 'Demo User', message: message || '(empty message)' };
    resultBox.textContent = 'Persisting to local queue before dispatch…';
    const outcome = await relay.submit({
      formId: 'landing-demo-form',
      payload,
      safeToRetry: true,
    });
    lastKeyBundle = {
      key: outcome.record.idempotencyKey,
      payload,
    };
    if (outcome.record.status === 'DELIVERED') {
      const persistence = outcome.record.receipt?.persistence || 'server';
      resultBox.textContent = `Delivered! Receipt ${outcome.record.receipt?.receiptId} (persistence: ${persistence}${outcome.record.receipt?.idempotentReplay ? ', idempotent replay' : ''}).`;
    } else if (outcome.record.status === 'QUEUED') {
      resultBox.textContent = `Queued locally (${outcome.record.operationId}). Refresh this page — it stays safe in IndexedDB and appears in the Relay App queue.`;
    } else {
      resultBox.textContent = `Status: ${outcome.record.status} — ${outcome.record.lastError || 'Check the Relay App Recovery Center.'}`;
    }
  });

  dupBtn?.addEventListener('click', async () => {
    if (!lastKeyBundle) {
      resultBox.textContent = 'Submit a message first, then click Test duplicate key to replay the exact same Idempotency-Key.';
      return;
    }
    if (offlineToggle.checked) {
      resultBox.textContent = 'Turn off simulated offline mode first to test server-side idempotency replay.';
      return;
    }
    resultBox.textContent = `Replaying Idempotency-Key ${lastKeyBundle.key}…`;
    const res = await relay.submit({
      formId: 'landing-demo-form',
      payload: lastKeyBundle.payload,
      idempotencyKey: lastKeyBundle.key,
      skipDuplicateGuard: true,
    });
    if (res.record.status === 'DELIVERED') {
      resultBox.textContent = res.record.receipt?.idempotentReplay
        ? `Duplicate prevented! Server returned original receipt ${res.record.receipt.receiptId} with idempotentReplay: true.`
        : `Server returned receipt ${res.record.receipt?.receiptId} (${res.record.receipt?.persistence}).`;
    } else {
      resultBox.textContent = `Replay result: ${res.record.status} — ${res.record.lastError}`;
    }
  });
}

document.querySelectorAll('[data-copy-target]').forEach(button => {
  button.addEventListener('click', async () => {
    const target = document.getElementById(button.getAttribute('data-copy-target'));
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target.textContent);
      const prev = button.textContent;
      button.textContent = 'Copied!';
      setTimeout(() => { button.textContent = prev; }, 1600);
    } catch {
      button.textContent = 'Copy manually';
    }
  });
});

start().catch(() => {
  if (resultBox) resultBox.textContent = 'Local storage could not be initialized in this browser context.';
});

// Hydrate live stats & checksum metadata when elements are present on landing page
(async () => {
  const statusEl = document.getElementById('landing-live-status');
  if (statusEl) {
    try {
      const stats = await relay.fetchServerStats();
      if (stats?.ok) {
        const aiOn = Object.entries(stats.aiProvidersConfigured || {}).filter(([, v]) => v).map(([k]) => k);
        statusEl.textContent = `Live API: v${stats.version} · ${stats.persistence} · ${stats.recordCount ?? '—'} stored receipts · ${Array.isArray(stats.endpoints) ? stats.endpoints.length : 9} endpoints · AI: ${aiOn.length ? aiOn.join(', ') : 'local-fallback'}`;
      }
    } catch { /* keep static copy */ }
  }
  const manifestEl = document.getElementById('landing-manifest-info');
  if (manifestEl) {
    try {
      const res = await fetch('./downloads/release-manifest.json', { cache: 'no-store' });
      if (res.ok) {
        const m = await res.json();
        const exe = (m.assets || []).find(a => a.name === 'Cellar-Relay-Setup.exe');
        if (exe) {
          manifestEl.textContent = `Verified v${m.version} Windows EXE: ${(exe.bytes / 1024).toFixed(1)} KiB · SHA-256 ${String(exe.sha256).slice(0, 12)}…`;
        }
      }
    } catch { /* ignore */ }
  }
})();
