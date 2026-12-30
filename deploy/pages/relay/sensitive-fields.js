/**
 * Cellar Relay — Sensitive Field Exclusion Policy
 *
 * Privacy-first default: never capture passwords, OTPs, payment data,
 * security tokens, hidden fields, or fields explicitly marked data-relay-ignore.
 */

const EXCLUDED_TYPES = new Set([
  'password',
  'hidden',
  'file',
  'submit',
  'reset',
  'button',
  'image',
  'checkbox',
  'radio',
  'range',
  'color',
]);

const EXCLUDED_AUTOCOMPLETE_PREFIXES = [
  'cc-',
  'new-password',
  'current-password',
  'one-time-code',
  'webauthn',
];

const SENSITIVE_NAME_PATTERN = /(^|[\s._:-])(pass(word|phrase|wd)?|pwd|otp|totp|2fa|mfa|pin|cvv|cvc|csc|card[-_ ]?(num|number|holder|exp)?|cc[-_ ]?(num|number|exp|csc)?|iban|routing|account[-_ ]?num(ber)?|ssn|sin|nin|tax[-_ ]?id|secret|token|auth[-_ ]?code|api[-_ ]?key|private[-_ ]?key|bearer|signature|captcha)($|[\s._:-])/i;

function normalizeFieldHint(value) {
  return String(value || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
}

export function classifyField(field) {
  if (!field) return { eligible: false, reason: 'missing-element' };
  const tag = String(field.tagName || '').toLowerCase();
  if (tag !== 'input' && tag !== 'textarea') {
    return { eligible: false, reason: 'unsupported-tag' };
  }
  if (field.disabled || field.readOnly) {
    return { eligible: false, reason: 'non-editable' };
  }
  if (field.hasAttribute?.('data-relay-ignore') || field.dataset?.relayIgnore !== undefined) {
    return { eligible: false, reason: 'explicit-ignore' };
  }
  const type = String(field.getAttribute?.('type') || field.type || 'text').toLowerCase().trim();
  if (EXCLUDED_TYPES.has(type)) {
    return { eligible: false, reason: `excluded-type:${type}` };
  }
  const autocomplete = String(field.getAttribute?.('autocomplete') || field.autocomplete || '').toLowerCase().trim();
  if (autocomplete) {
    const tokens = autocomplete.split(/\s+/);
    for (const token of tokens) {
      if (EXCLUDED_AUTOCOMPLETE_PREFIXES.some(prefix => token.startsWith(prefix))) {
        return { eligible: false, reason: `excluded-autocomplete:${token}` };
      }
    }
  }
  const hints = [
    field.name,
    field.id,
    field.getAttribute?.('aria-label'),
    field.getAttribute?.('data-field'),
    field.placeholder,
  ].filter(Boolean).join(' ');

  if (hints && SENSITIVE_NAME_PATTERN.test(normalizeFieldHint(hints))) {
    return { eligible: false, reason: 'sensitive-field-name' };
  }

  return { eligible: true, reason: 'eligible-text-field' };
}

export function isEligibleField(field) {
  return classifyField(field).eligible;
}

export function getFieldKey(field, fallbackIndex = 0) {
  return String(field.name || field.id || field.getAttribute?.('data-relay-field') || `field_${fallbackIndex}`).trim();
}

export function sanitizePayloadForLog(payload) {
  if (!payload || typeof payload !== 'object') return {};
  const result = {};
  for (const [key, value] of Object.entries(payload)) {
    if (SENSITIVE_NAME_PATTERN.test(normalizeFieldHint(key))) {
      result[key] = '[REDACTED]';
    } else if (typeof value === 'string') {
      result[key] = value.length > 0 ? `[${value.length} chars]` : '';
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      result[key] = value;
    } else if (value == null) {
      result[key] = null;
    } else {
      result[key] = '[object]';
    }
  }
  return result;
}
