/**
 * Cellar Relay — Optional Client-Side Encryption Vault (AES-GCM-256 + PBKDF2)
 *
 * Uses the browser/Node standard Web Crypto API. Never stores passphrases,
 * never sends keys over the network, and fails closed on wrong passphrases.
 */

const ITERATIONS = 120000;
const SALT_BYTES = 16;
const IV_BYTES = 12;

function toBase64(bytes) {
  let binary = '';
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
  return globalThis.btoa(binary);
}

function fromBase64(b64) {
  const binary = globalThis.atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function isVaultSupported() {
  return Boolean(globalThis.crypto?.subtle && globalThis.crypto?.getRandomValues);
}

async function deriveKey(passphrase, salt) {
  const enc = new TextEncoder();
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(String(passphrase)),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );
  return globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptText(plaintext, passphrase) {
  if (!isVaultSupported()) throw new Error('Web Crypto API is unavailable in this environment.');
  if (!passphrase || String(passphrase).length < 6) {
    throw new Error('Passphrase must be at least 6 characters.');
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveKey(passphrase, salt);
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(String(plaintext ?? ''))
  );
  return {
    alg: 'AES-GCM-256',
    kdf: 'PBKDF2-SHA256',
    iterations: ITERATIONS,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ct: toBase64(new Uint8Array(ciphertext)),
  };
}

export async function decryptText(envelope, passphrase) {
  if (!isVaultSupported()) throw new Error('Web Crypto API is unavailable in this environment.');
  if (!envelope || envelope.alg !== 'AES-GCM-256' || !envelope.salt || !envelope.iv || !envelope.ct) {
    throw new Error('Invalid encrypted envelope.');
  }
  const salt = fromBase64(envelope.salt);
  const iv = fromBase64(envelope.iv);
  const ct = fromBase64(envelope.ct);
  const key = await deriveKey(passphrase, salt);
  try {
    const plain = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return new TextDecoder().decode(plain);
  } catch {
    throw new Error('Decryption failed — incorrect passphrase or corrupted data.');
  }
}
