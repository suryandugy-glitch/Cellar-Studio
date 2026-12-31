/**
 * Cellar Relay — Zero-Knowledge Transfer Capsule (Phone <-> PC)
 *
 * Compresses (deflate-raw via Web Compression Streams when available) and
 * optionally encrypts (AES-GCM-256 + PBKDF2) a draft into a portable,
 * server-free URL fragment (`#capsule=...`) or `.relay-capsule` payload.
 *
 * Because URL fragments (`#...`) are never transmitted in HTTP requests,
 * drafts move securely between devices with zero cloud account or backend.
 */

import { encryptText, decryptText, isVaultSupported } from './crypto-vault.js';

export const CAPSULE_PREFIX = 'rc1_';
export const MAX_CAPSULE_CHARS = 32768;

function bytesToBase64Url(bytes) {
  let binary = '';
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function compressUtf8(text) {
  const raw = new TextEncoder().encode(text);
  if (typeof globalThis.CompressionStream !== 'function') {
    return { mode: 'u', bytes: raw };
  }
  try {
    const cs = new globalThis.CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    writer.write(raw);
    writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    const compressed = new Uint8Array(buf);
    return compressed.length < raw.length
      ? { mode: 'z', bytes: compressed }
      : { mode: 'u', bytes: raw };
  } catch {
    return { mode: 'u', bytes: raw };
  }
}

async function decompressUtf8(mode, bytes) {
  if (mode === 'u') return new TextDecoder().decode(bytes);
  if (mode !== 'z') throw new Error('Unsupported capsule compression format.');
  if (typeof globalThis.DecompressionStream !== 'function') {
    throw new Error('This browser cannot decompress this capsule.');
  }
  const ds = new globalThis.DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const buf = await new Response(ds.readable).arrayBuffer();
  return new TextDecoder().decode(buf);
}

/**
 * Pack a draft record into a portable Transfer Capsule string.
 * When `passphrase` is provided, contents are encrypted with AES-GCM-256.
 */
export async function createTransferCapsule(draft, { passphrase = '' } = {}) {
  if (!draft || typeof draft !== 'object') {
    throw new Error('A draft object is required to create a transfer capsule.');
  }
  const inner = JSON.stringify({
    v: 1,
    t: String(draft.title || 'Shared Draft').slice(0, 120),
    f: String(draft.formId || 'transferred').slice(0, 64),
    tags: Array.isArray(draft.tags) ? draft.tags.slice(0, 6) : [],
    fields: draft.fields && typeof draft.fields === 'object' ? draft.fields : {},
    at: draft.updatedAt || new Date().toISOString(),
  });

  const cleanPass = String(passphrase || '');
  let envelope;
  let encrypted = false;
  if (cleanPass) {
    if (!isVaultSupported()) {
      throw new Error('Web Crypto API is unavailable for capsule encryption.');
    }
    const enc = await encryptText(inner, cleanPass);
    envelope = JSON.stringify({ e: 1, p: enc });
    encrypted = true;
  } else {
    envelope = JSON.stringify({ e: 0, p: inner });
  }

  const { mode, bytes } = await compressUtf8(envelope);
  const token = `${CAPSULE_PREFIX}${mode}.${bytesToBase64Url(bytes)}`;
  if (token.length > MAX_CAPSULE_CHARS) {
    throw new Error(`Draft is too large for a single transfer capsule (${token.length} chars > ${MAX_CAPSULE_CHARS}). Export as encrypted JSON instead.`);
  }
  return {
    token,
    encrypted,
    compressed: mode === 'z',
    rawBytes: new TextEncoder().encode(inner).length,
    capsuleBytes: token.length,
    savingsPct: Math.max(0, Math.round((1 - token.length / Math.max(1, inner.length)) * 100)),
  };
}

/**
 * Inspect whether a capsule token requires a passphrase without decrypting.
 */
export async function inspectTransferCapsule(token) {
  const clean = String(token || '').trim().replace(/^#?capsule=/, '');
  if (!clean.startsWith(CAPSULE_PREFIX)) {
    throw new Error('Not a valid Cellar Relay transfer capsule.');
  }
  const rest = clean.slice(CAPSULE_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot !== 1) throw new Error('Malformed capsule header.');
  const mode = rest[0];
  const payload = rest.slice(2);
  const bytes = base64UrlToBytes(payload);
  const envelopeText = await decompressUtf8(mode, bytes);
  const envelope = JSON.parse(envelopeText);
  return {
    encrypted: envelope.e === 1,
    compressed: mode === 'z',
    envelope,
  };
}

/**
 * Decode (and decrypt if protected) a Transfer Capsule back into draft data.
 */
export async function openTransferCapsule(token, { passphrase = '' } = {}) {
  const { encrypted, compressed, envelope } = await inspectTransferCapsule(token);
  let innerText;
  if (encrypted) {
    if (!passphrase) {
      const err = new Error('This transfer capsule is encrypted. Enter the passphrase to unlock it.');
      err.code = 'PASSPHRASE_REQUIRED';
      throw err;
    }
    innerText = await decryptText(envelope.p, passphrase);
  } else {
    innerText = envelope.p;
  }
  const parsed = JSON.parse(innerText);
  if (!parsed || typeof parsed !== 'object' || typeof parsed.fields !== 'object') {
    throw new Error('Capsule contents are invalid.');
  }
  return {
    title: String(parsed.t || 'Transferred Draft').slice(0, 120),
    formId: String(parsed.f || 'transferred').slice(0, 64),
    tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 6) : [],
    fields: parsed.fields,
    sourceUpdatedAt: parsed.at || null,
    encrypted,
    compressed,
  };
}

export function buildCapsuleUrl(baseUrl, token) {
  const cleanBase = String(baseUrl || '').split('#')[0].split('?')[0];
  return `${cleanBase}#capsule=${encodeURIComponent(token)}`;
}
