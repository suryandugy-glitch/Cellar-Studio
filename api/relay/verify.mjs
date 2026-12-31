/**
 * Cellar Relay — Bulk Status Verification API
 *
 * Checks up to 50 idempotency keys in a single HTTP request to reconcile
 * STATUS_UNKNOWN records quickly after network recovery.
 */
import {
  createRateLimiter,
  createRelayStore,
  getClientKey,
  isValidKey,
  resolveAllowedOrigin,
} from '../../server/relay-store.mjs';

const MAX_BODY_BYTES = 16384;
const MAX_KEYS = 50;
const defaultLimiter = createRateLimiter({ maxRequests: 60, windowMs: 60000 });

function sendJson(res, status, data, extraHeaders = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  let raw = req.body;
  if (raw === undefined) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Request too large (max 16 KiB).'), { status: 413 });
      chunks.push(chunk);
    }
    raw = Buffer.concat(chunks);
  }
  if (typeof raw === 'string' || Buffer.isBuffer(raw)) {
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) throw Object.assign(new Error('Request too large (max 16 KiB).'), { status: 413 });
    try {
      raw = JSON.parse(raw.toString('utf8'));
    } catch {
      throw Object.assign(new Error('Malformed JSON body.'), { status: 400 });
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Object.assign(new Error('Expected JSON object with a "keys" array.'), { status: 400 });
  }
  return raw;
}

export function buildVerifyHandler({ getStore = createRelayStore, rateLimiter = defaultLimiter, env = process.env } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const allowedOrigin = resolveAllowedOrigin(req, env);
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
      res.statusCode = allowedOrigin ? 204 : 403;
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST, OPTIONS');
      return sendJson(res, 405, { error: 'Method not allowed. Use POST.' });
    }

    const limit = rateLimiter.check(getClientKey(req));
    res.setHeader('X-RateLimit-Remaining', String(limit.remaining));
    if (!limit.allowed) {
      return sendJson(res, 429, { error: 'Rate limit exceeded.', code: 'RATE_LIMITED' }, { 'Retry-After': String(limit.retryAfterSec) });
    }

    let body;
    try {
      body = await readBody(req);
    } catch (error) {
      return sendJson(res, error.status || 400, { error: error.message });
    }

    if (!Array.isArray(body.keys) || body.keys.length === 0) {
      return sendJson(res, 400, { error: 'Provide a non-empty "keys" array.' });
    }
    if (body.keys.length > MAX_KEYS) {
      return sendJson(res, 400, { error: `Maximum ${MAX_KEYS} keys per request.` });
    }

    const uniqueKeys = [...new Set(body.keys.map(k => String(k || '').trim()))];
    const store = getStore();
    let found = 0;
    let missing = 0;
    let invalid = 0;

    const results = await Promise.all(uniqueKeys.map(async key => {
      if (!isValidKey(key)) {
        invalid++;
        return { idempotencyKey: key, valid: false, found: false, error: 'Invalid Idempotency-Key format.' };
      }
      try {
        const record = await store.getByKey(key);
        if (!record) {
          missing++;
          return { idempotencyKey: key, valid: true, found: false };
        }
        found++;
        return {
          idempotencyKey: key,
          valid: true,
          found: true,
          receipt: {
            receiptId: record.receiptId,
            operationId: record.operationId,
            acceptedAt: record.acceptedAt,
            status: record.status,
            persistence: store.persistence,
          },
        };
      } catch {
        return { idempotencyKey: key, valid: true, found: false, error: 'Lookup temporarily unavailable.' };
      }
    }));

    return sendJson(res, 200, {
      ok: true,
      persistence: store.persistence,
      checked: uniqueKeys.length,
      found,
      missing,
      invalid,
      results,
    });
  };
}

export default buildVerifyHandler();
