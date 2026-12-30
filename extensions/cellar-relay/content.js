/**
 * Cellar Relay MV3 Content Script — Injected ONLY when the user explicitly
 * enables protection for the active site origin.
 *
 * Strictly excludes password, OTP, payment, hidden, and sensitive inputs.
 * Never submits forms automatically. Stores drafts locally in chrome.storage.local.
 */
(() => {
  if (window.__cellarRelayExtActive) return;
  window.__cellarRelayExtActive = true;

  const SENSITIVE_RE = /(pass(word|phrase|wd)?|pwd|otp|totp|2fa|mfa|pin|cvv|cvc|card|iban|ssn|secret|token|api[-_ ]?key)/i;
  const EXCLUDED_TYPES = new Set(['password', 'hidden', 'file', 'submit', 'reset', 'button', 'checkbox', 'radio']);

  function isEligible(el) {
    if (!el || !['INPUT', 'TEXTAREA'].includes(el.tagName)) return false;
    if (el.disabled || el.readOnly || el.hasAttribute('data-relay-ignore')) return false;
    const type = (el.getAttribute('type') || el.type || 'text').toLowerCase();
    if (EXCLUDED_TYPES.has(type)) return false;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.includes('password') || ac.includes('cc-') || ac.includes('one-time-code')) return false;
    const hint = `${el.name || ''} ${el.id || ''} ${el.getAttribute('aria-label') || ''}`;
    if (SENSITIVE_RE.test(hint)) return false;
    return true;
  }

  function fieldId(el, idx) {
    return el.name || el.id || `field_${idx}`;
  }

  let timer = null;
  function saveNow() {
    const origin = location.origin;
    const fields = {};
    let hasText = false;
    document.querySelectorAll('input, textarea').forEach((el, idx) => {
      if (!isEligible(el)) return;
      if (typeof el.value === 'string' && el.value.trim()) {
        fields[fieldId(el, idx)] = el.value;
        hasText = true;
      }
    });
    if (!hasText) return;
    chrome.storage.local.get(['drafts'], data => {
      const drafts = data.drafts || {};
      drafts[origin] = {
        origin,
        pathname: location.pathname,
        updatedAt: new Date().toISOString(),
        fields,
      };
      chrome.storage.local.set({ drafts });
    });
  }

  document.addEventListener('input', event => {
    if (!isEligible(event.target)) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(saveNow, 400);
  }, true);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'RELAY_RESTORE_ORIGIN') {
      chrome.storage.local.get(['drafts'], data => {
        const draft = data.drafts?.[location.origin];
        if (!draft?.fields) return sendResponse({ restored: 0 });
        let restored = 0;
        document.querySelectorAll('input, textarea').forEach((el, idx) => {
          if (!isEligible(el)) return;
          const key = fieldId(el, idx);
          if (Object.prototype.hasOwnProperty.call(draft.fields, key)) {
            el.value = draft.fields[key];
            el.dispatchEvent(new Event('input', { bubbles: true }));
            restored++;
          }
        });
        sendResponse({ restored });
      });
      return true;
    }
    return false;
  });
})();
