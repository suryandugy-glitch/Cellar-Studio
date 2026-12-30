/**
 * Cellar Relay — Idempotency & Operation Key Manager
 *
 * Generates unique operation IDs and idempotency keys, computes deterministic
 * canonical SHA-256 payload fingerprints, and guards against accidental
 * duplicate clicks on the same logical submission.
 */

export function generateId(prefix = 'op') {
  let randomPart;
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    randomPart = globalThis.crypto.randomUUID();
  } else if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    randomPart = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  } else {
    throw new Error('Secure random generator is unavailable in this environment.');
  }
  return prefix ? `${prefix}_${randomPart}` : randomPart;
}

export function canonicalize(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalize).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return '{' + keys
    .filter(key => value[key] !== undefined)
    .map(key => JSON.stringify(key) + ':' + canonicalize(value[key]))
    .join(',') + '}';
}

function bytesToHex(buffer) {
  return Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('');
}

export async function hashPayload(payload) {
  const canonical = canonicalize(payload ?? {});
  const encoder = new TextEncoder();
  const data = encoder.encode(canonical);
  if (globalThis.crypto?.subtle?.digest) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
    return bytesToHex(digest);
  }
  // Minimal deterministic fallback (FNV-1a 64-bit pair) only if SubtleCrypto is absent (e.g. non-secure HTTP dev origin).
  let h1 = 0xdeadbeef ^ data.length;
  let h2 = 0x41c6ce57 ^ data.length;
  for (let i = 0; i < data.length; i++) {
    const ch = data[i];
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 'fnv_' + (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

export function isValidIdempotencyKey(key) {
  return typeof key === 'string' && key.length >= 8 && key.length <= 128 && /^[A-Za-z0-9_.:-]+$/.test(key);
}

export class IdempotencyManager {
  constructor({ clickWindowMs = 1500 } = {}) {
    this.clickWindowMs = clickWindowMs;
    this.recentFingerprints = new Map();
  }

  async createKeyBundle(formId, payload, customKey = null) {
    const payloadHash = await hashPayload(payload);
    const idempotencyKey = customKey && isValidIdempotencyKey(customKey)
      ? customKey
      : generateId('rlk');
    return {
      operationId: generateId('op'),
      idempotencyKey,
      payloadHash,
      formId: String(formId || 'default'),
    };
  }

  checkDuplicateClick(formId, payloadHash, now = Date.now()) {
    // Prune expired entries first
    for (const [signature, entry] of this.recentFingerprints.entries()) {
      if (now - entry.at > this.clickWindowMs) {
        this.recentFingerprints.delete(signature);
      }
    }
    const signature = `${formId}::${payloadHash}`;
    const existing = this.recentFingerprints.get(signature);
    if (existing && (now - existing.at) <= this.clickWindowMs) {
      return existing;
    }
    return null;
  }

  recordSubmission(formId, payloadHash, operationId, idempotencyKey, now = Date.now()) {
    const signature = `${formId}::${payloadHash}`;
    this.recentFingerprints.set(signature, { operationId, idempotencyKey, at: now });
  }
}
