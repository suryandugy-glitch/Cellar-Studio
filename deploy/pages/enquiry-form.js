'use strict';

(() => {
  const form = document.querySelector('#enquiry-form');
  if (!form) return;

  const status = document.querySelector('#enquiry-status');
  const send = form.querySelector('button[type="submit"]');
  const email = form.elements.email;
  const topic = form.elements.topic;
  const message = form.elements.message;
  const consent = document.querySelector('#enquiry-consent');
  const openRelayLink = document.querySelector('#enquiry-open-relay');
  const DRAFT_KEY = 'cellar-relay-contact-draft-v1';
  let draftTimer = null;

  function syncRelayLink() {
    if (!openRelayLink) return;
    if (!topic.value && !message.value.trim()) {
      openRelayLink.href = './relay-app.html#drafts';
      return;
    }
    const params = new URLSearchParams({
      title: topic.value ? `Enquiry: ${topic.value}` : 'Cellar Studio Enquiry Draft',
      text: message.value.trim(),
    });
    openRelayLink.href = `./relay-app.html?${params.toString()}`;
  }

  function restoreRelayDraft() {
    try {
      const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      if (!saved || typeof saved !== 'object') return;
      if (!email.value && typeof saved.email === 'string') email.value = saved.email;
      if (!topic.value && typeof saved.topic === 'string') topic.value = saved.topic;
      if (!message.value && typeof saved.message === 'string') message.value = saved.message;
      if (saved.email || saved.topic || saved.message) {
        status.textContent = 'Draft restored locally by Cellar Relay.';
        syncRelayLink();
      }
    } catch { /* ignore storage errors */ }
  }

  function saveRelayDraft() {
    try {
      syncRelayLink();
      if (!email.value && !topic.value && !message.value.trim()) {
        localStorage.removeItem(DRAFT_KEY);
        return;
      }
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        email: email.value,
        topic: topic.value,
        message: message.value,
        savedAt: new Date().toISOString(),
      }));
    } catch { /* ignore storage errors */ }
  }

  function clearRelayDraft() {
    try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
  }

  if (new URLSearchParams(window.location.search).get('topic') === 'guard' && !topic.value) {
    topic.value = 'Cellar Guard support';
  }
  restoreRelayDraft();

  const validation = [
    [email, () => email.validity.typeMismatch ? 'Enter a valid email address or leave this field blank.' : ''],
    [topic, () => topic.value ? '' : 'Choose a topic.'],
    [message, () => message.value.trim().length < 10 ? 'Write at least 10 characters.' : ''],
    [consent, () => consent.checked ? '' : 'Confirm that you agree to send these details.']
  ].map(([field, getError]) => ({
    field,
    getError,
    error: document.querySelector(`#${field.id}-error`),
    help: field.getAttribute('aria-describedby')
  }));

  function showError({ field, error, help }, text) {
    error.textContent = text;
    field.setAttribute('aria-invalid', String(Boolean(text)));
    const descriptions = [help, text && error.id].filter(Boolean).join(' ');
    if (descriptions) field.setAttribute('aria-describedby', descriptions);
    else field.removeAttribute('aria-describedby');
  }

  for (const item of validation) {
    item.field.addEventListener('input', () => {
      if (item.error.textContent) showError(item, item.getError());
      if (item.field !== consent) {
        if (draftTimer) clearTimeout(draftTimer);
        draftTimer = setTimeout(saveRelayDraft, 300);
      }
    });
  }

  form.addEventListener('submit', event => {
    if (send.disabled) {
      event.preventDefault();
      return;
    }

    let firstInvalid;
    for (const item of validation) {
      const error = item.getError();
      showError(item, error);
      if (error) firstInvalid ??= item.field;
    }
    if (firstInvalid) {
      event.preventDefault();
      status.textContent = 'Please correct the highlighted fields.';
      firstInvalid.focus();
      return;
    }

    // Gmail uses the subject to thread automated mail. Give each enquiry its own reference.
    const randomBytes = crypto.getRandomValues(new Uint8Array(8));
    const reference = Array.from(randomBytes, byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
    form.elements.namedItem('_subject').value = `Cellar Studio | ${topic.value} | #${reference}`;

    clearRelayDraft();
    status.textContent = 'Sending your message…';
    send.disabled = true;
  });

  form.addEventListener('reset', () => {
    clearRelayDraft();
    for (const item of validation) showError(item, '');
    send.disabled = false;
    status.textContent = 'Form cleared.';
  });

  window.addEventListener('pageshow', () => {
    send.disabled = false;
    status.textContent = '';
  });

  form.noValidate = true;
})();
