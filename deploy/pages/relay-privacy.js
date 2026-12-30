/**
 * Cellar Relay — Standalone Cookie & Privacy Preferences Center
 *
 * Non-blocking, accessible, local-only privacy controls styled natively
 * for Cellar Relay. Zero tracking cookies, zero third-party ad scripts.
 */
(() => {
  'use strict';
  const KEY = 'cellar-relay-privacy-v1';
  const defaults = { decided: false, essential: true, healthProbes: true, localDiagnostics: false, updatedAt: null };

  const read = () => {
    try {
      const raw = window.localStorage.getItem(KEY);
      if (!raw) return { ...defaults };
      const parsed = JSON.parse(raw);
      return {
        decided: Boolean(parsed.decided),
        essential: true,
        healthProbes: parsed.healthProbes !== false,
        localDiagnostics: Boolean(parsed.localDiagnostics),
        updatedAt: parsed.updatedAt || null,
      };
    } catch {
      return { ...defaults };
    }
  };

  const write = (next) => {
    const record = { ...defaults, ...next, essential: true, decided: true, updatedAt: new Date().toISOString() };
    try { window.localStorage.setItem(KEY, JSON.stringify(record)); } catch { /* private mode */ }
    window.dispatchEvent(new CustomEvent('relay-privacy-changed', { detail: record }));
    return record;
  };

  const createUI = () => {
    if (!document.body || document.getElementById('relay-privacy-dialog')) return;

    const banner = document.createElement('aside');
    banner.id = 'relay-cookie-banner';
    banner.className = 'r-cookie-banner';
    banner.setAttribute('aria-label', 'Privacy and cookie preferences');
    banner.hidden = true;
    banner.innerHTML = `
      <div class="r-cookie-head">
        <strong>Your data stays on your device</strong>
        <span class="relay-badge relay-badge-success">No trackers</span>
      </div>
      <p>Cellar Relay uses essential browser storage (IndexedDB &amp; local preferences) for draft recovery and offline queues. No advertising cookies or hidden analytics are used.</p>
      <div class="r-cookie-actions">
        <button type="button" class="relay-btn relay-btn-sm relay-btn-primary" data-rp-accept>Accept defaults</button>
        <button type="button" class="relay-btn relay-btn-sm" data-rp-essential>Essential only</button>
        <button type="button" class="relay-btn relay-btn-sm" data-rp-customize>Cookie settings</button>
      </div>`;

    const dialog = document.createElement('div');
    dialog.id = 'relay-privacy-dialog';
    dialog.className = 'relay-modal-backdrop';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'rp-title');
    dialog.hidden = true;
    dialog.innerHTML = `
      <div class="relay-modal r-privacy-modal">
        <div class="relay-card-head" style="margin-bottom:10px">
          <div>
            <span class="relay-kicker">Privacy Center</span>
            <h2 id="rp-title" style="margin:0">Cookie &amp; Storage Settings</h2>
          </div>
          <button type="button" class="relay-btn relay-btn-sm" data-rp-close>Close</button>
        </div>
        <p class="r-small r-muted" style="margin:0 0 14px">Manage how Cellar Relay uses local browser storage. Changes take effect immediately and stay only on this device.</p>
        <div class="r-privacy-list">
          <label class="r-privacy-row">
            <div>
              <strong>Essential local storage</strong>
              <small>IndexedDB drafts, offline queue, receipts, and your theme preference. Always active so Relay can function.</small>
            </div>
            <input type="checkbox" checked disabled>
          </label>
          <label class="r-privacy-row">
            <div>
              <strong>Network health probes</strong>
              <small>Lightweight requests to <code>/api/relay/health</code> to detect unstable connections and latency spikes.</small>
            </div>
            <input type="checkbox" id="rp-probes">
          </label>
          <label class="r-privacy-row">
            <div>
              <strong>Local diagnostic counters</strong>
              <small>Optional on-device probe &amp; queue counts for debugging exports. Draft text is <strong>never</strong> recorded.</small>
            </div>
            <input type="checkbox" id="rp-diag">
          </label>
        </div>
        <div class="relay-actions" style="margin-top:16px">
          <button type="button" class="relay-btn relay-btn-primary" data-rp-save>Save preferences</button>
          <button type="button" class="relay-btn" data-rp-essential-modal>Essential only</button>
        </div>
      </div>`;

    document.body.append(banner, dialog);

    const openDialog = () => {
      const prefs = read();
      document.getElementById('rp-probes').checked = prefs.healthProbes;
      document.getElementById('rp-diag').checked = prefs.localDiagnostics;
      dialog.hidden = false;
      dialog.querySelector('[data-rp-save]').focus();
    };
    const closeDialog = () => { dialog.hidden = true; };

    banner.querySelector('[data-rp-accept]').addEventListener('click', () => {
      write({ healthProbes: true, localDiagnostics: false });
      banner.hidden = true;
    });
    banner.querySelector('[data-rp-essential]').addEventListener('click', () => {
      write({ healthProbes: false, localDiagnostics: false });
      banner.hidden = true;
    });
    banner.querySelector('[data-rp-customize]').addEventListener('click', openDialog);

    dialog.querySelector('[data-rp-close]').addEventListener('click', closeDialog);
    dialog.addEventListener('click', e => { if (e.target === dialog) closeDialog(); });
    dialog.querySelector('[data-rp-save]').addEventListener('click', () => {
      write({
        healthProbes: document.getElementById('rp-probes').checked,
        localDiagnostics: document.getElementById('rp-diag').checked,
      });
      banner.hidden = true;
      closeDialog();
    });
    dialog.querySelector('[data-rp-essential-modal]').addEventListener('click', () => {
      write({ healthProbes: false, localDiagnostics: false });
      banner.hidden = true;
      closeDialog();
    });

    document.addEventListener('click', e => {
      const trigger = e.target.closest?.('[data-open-relay-privacy]');
      if (trigger) {
        e.preventDefault();
        openDialog();
      }
    });

    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !dialog.hidden) closeDialog();
    });

    window.cellarRelayPrivacy = { open: openDialog, get: read, reset: () => {
      try { window.localStorage.removeItem(KEY); } catch { /* ignore */ }
      banner.hidden = false;
    }};

    if (!read().decided) {
      banner.hidden = false;
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', createUI, { once: true });
  } else {
    createUI();
  }
})();
