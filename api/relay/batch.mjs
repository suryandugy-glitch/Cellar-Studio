/**
 * Cellar Relay — Batch Idempotent Submission API
 *
 * Accepts up to 25 logical operations in a single HTTP round-trip so mobile
 * clients on unstable links can drain queued submissions quickly without
 * paying N sequential TLS handshakes.
 */
import {
  computePayloadHash,
  createRateLimiter,
  createRelayStore,
  getClientKey,
  isValidKey,
  resolveAllowedOrigin,
} from '../../server/relay-store.mjs';

const MAX_BODY_BYTES = 131072; // 128 KiB
const MAX_ITEMS = 25;
const defaultLimiter = createRateLimiter({ maxRequests: 30, windowMs: 60000 });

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
      if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Batch payload too large (max 128 KiB).'), { status: 413 });
      chunks.push(chunk);
    }
    raw = Buffer.concat(chunks);
  }
  if (typeof raw === 'string' || Buffer.isBuffer(raw)) {
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) throw Object.assign(new Error('Batch payload too large (max 128 KiB).'), { status: 413 });
    try {
      raw = JSON.parse(raw.toString('utf8'));
    } catch {
      throw Object.assign(new Error('Malformed JSON body.'), { status: 400 });
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Object.assign(new Error('Expected JSON object with an "items" array.'), { status: 400 });
  }
  return raw;
}

export function buildBatchHandler({ getStore = createRelayStore, rateLimiter = defaultLimiter, env = process.env } = {}) {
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
      return sendJson(res, 429, { error: 'Batch rate limit exceeded.', code: 'RATE_LIMITED' }, { 'Retry-After': String(limit.retryAfterSec) });
    }

    let body;
    try {
      body = await readBody(req);
    } catch (error) {
      return sendJson(res, error.status || 400, { error: error.message });
    }

    if (!Array.isArray(body.items) || body.items.length === 0) {
      return sendJson(res, 400, { error: 'Provide a non-empty "items" array.' });
    }
    if (body.items.length > MAX_ITEMS) {
      return sendJson(res, 400, { error: `Batch exceeds maximum size of ${MAX_ITEMS} items.` });
    }

    const store = getStore();
    const results = [];
    const summary = { total: body.items.length, created: 0, replayed: 0, conflicted: 0, failed: 0 };

    for (let idx = 0; idx < body.items.length; idx++) {
      const entry = body.items[idx];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        summary.failed++;
        results.push({ index: idx, ok: false, status: 400, code: 'INVALID_ITEM', error: 'Item must be an object.' });
        continue;
      }
      const key = typeof entry.idempotencyKey === 'string' ? entry.idempotencyKey.trim() : '';
      if (!isValidKey(key)) {
        summary.failed++;
        results.push({ index: idx, ok: false, status: 400, code: 'MISSING_OR_INVALID_IDEMPOTENCY_KEY', error: 'Valid idempotencyKey required.' });
        continue;
      }
      const payload = entry.payload && typeof entry.payload === 'object' && !Array.isArray(entry.payload) ? entry.payload : null;
      if (!payload) {
        summary.failed++;
        results.push({ index: idx, ok: false, status: 400, idempotencyKey: key, code: 'INVALID_PAYLOAD', error: 'Payload object required.' });
        continue;
      }

      const applicationId = typeof entry.applicationId === 'string' ? entry.applicationId.trim().slice(0, 80) : 'cellar-relay-web';
      const formId = typeof entry.formId === 'string' ? entry.formId.trim().slice(0, 80) : 'default';
      const operationId = typeof entry.operationId === 'string' ? entry.operationId.trim().slice(0, 128) : '';
      const clientCreatedAt = typeof entry.clientCreatedAt === 'string' ? entry.clientCreatedAt.slice(0, 40) : null;
      const payloadHash = computePayloadHash({ formId, applicationId, payload });
      const keys = Object.keys(payload);
      const payloadSummary = { fieldCount: keys.length, fields: keys.slice(0, 20), bytes: Buffer.byteLength(JSON.stringify(payload)) };

      try {
        const resItem = await store.reserveAndCreate({
          idempotencyKey: key,
          operationId,
          applicationId,
          formId,
          payloadHash,
          payloadSummary,
          clientCreatedAt,
        });
        if (resItem.outcome === 'created') {
          summary.created++;
          results.push({
            index: idx, ok: true, status: 201, idempotentReplay: false,
            idempotencyKey: key, receiptId: resItem.record.receiptId, operationId: resItem.record.operationId,
            acceptedAt: resItem.record.acceptedAt,
          });
        } else if (resItem.outcome === 'replay') {
          summary.replayed++;
          results.push({
            index: idx, ok: true, status: 200, idempotentReplay: true,
            idempotencyKey: key, receiptId: resItem.existing.receiptId, operationId: resItem.existing.operationId,
            acceptedAt: resItem.existing.acceptedAt,
          });
        } else if (resItem.outcome === 'conflict') {
          summary.conflicted++;
          results.push({
            index: idx, ok: false, status: 409, code: 'IDEMPOTENCY_CONFLICT',
            idempotencyKey: key, error: 'Payload mismatch for existing idempotencyKey.',
          });
        } else {
          summary.conflicted++;
          results.push({ index: idx, ok: false, status: 409, code: 'REQUEST_IN_PROGRESS', idempotencyKey: key });
        }
      } catch {
        summary.failed++;
        results.push({ index: idx, ok: false, status: 503, code: 'STORE_UNAVAILABLE', idempotencyKey: key });
      }
    }

    const httpStatus = (summary.conflicted > 0 || summary.failed > 0) ? 207 : 200;
    return sendJson(res, httpStatus, {
      ok: summary.failed === 0 && summary.conflicted === 0,
      persistence: store.persistence,
      summary,
      results,
    });
  };
}

export default buildBatchHandler();
