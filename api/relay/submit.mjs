import {
  computePayloadHash,
  createRateLimiter,
  createRelayStore,
  getClientKey,
  isValidKey,
  resolveAllowedOrigin,
} from '../../server/relay-store.mjs';

const MAX_BODY_BYTES = 32768;
const defaultLimiter = createRateLimiter({ maxRequests: 60, windowMs: 60000 });

function sendJson(res, status, data, extraHeaders = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.end(JSON.stringify(data));
}

async function readJsonBody(req) {
  const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (contentType && contentType !== 'application/json') {
    throw Object.assign(new Error('Expected application/json content type.'), { status: 415 });
  }
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) {
    throw Object.assign(new Error('Request payload too large (max 32 KiB).'), { status: 413 });
  }
  let raw = req.body;
  if (raw === undefined) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        throw Object.assign(new Error('Request payload too large (max 32 KiB).'), { status: 413 });
      }
      chunks.push(chunk);
    }
    raw = Buffer.concat(chunks);
  }
  if (typeof raw === 'string' || Buffer.isBuffer(raw)) {
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) {
      throw Object.assign(new Error('Request payload too large (max 32 KiB).'), { status: 413 });
    }
    try {
      raw = JSON.parse(raw.toString('utf8'));
    } catch {
      throw Object.assign(new Error('Malformed JSON body.'), { status: 400 });
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Object.assign(new Error('Request body must be a JSON object.'), { status: 400 });
  }
  return raw;
}

function summarizePayload(payload) {
  const keys = Object.keys(payload || {});
  return {
    fieldCount: keys.length,
    fields: keys.slice(0, 20),
    bytes: Buffer.byteLength(JSON.stringify(payload || {})),
  };
}

export function buildSubmitHandler({ getStore = createRelayStore, rateLimiter = defaultLimiter, env = process.env } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const allowedOrigin = resolveAllowedOrigin(req, env);
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Idempotency-Key, X-Relay-Operation-Id, X-Relay-Demo-Mode');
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
      return sendJson(res, 429, {
        error: 'Rate limit exceeded. Respect Retry-After before retrying.',
        code: 'RATE_LIMITED',
      }, { 'Retry-After': String(limit.retryAfterSec) });
    }

    const demoFault = String(req.headers['x-relay-demo-mode'] || '').trim().toLowerCase();
    if (demoFault === '503') {
      return sendJson(res, 503, { error: 'Simulated temporary server failure (503).', simulated: true }, { 'Retry-After': '3' });
    }
    if (demoFault === '429') {
      return sendJson(res, 429, { error: 'Simulated rate limit exceeded (429).', simulated: true }, { 'Retry-After': '5' });
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      return sendJson(res, error.status || 400, { error: error.message });
    }

    const headerKey = req.headers['idempotency-key'];
    const idempotencyKey = typeof headerKey === 'string' && headerKey.trim()
      ? headerKey.trim()
      : (typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '');

    if (!isValidKey(idempotencyKey)) {
      return sendJson(res, 400, {
        error: 'A valid Idempotency-Key header (8–128 alphanumeric, _, ., :, - characters) is required.',
        code: 'MISSING_OR_INVALID_IDEMPOTENCY_KEY',
      });
    }

    const payload = body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
      ? body.payload
      : null;
    if (!payload) {
      return sendJson(res, 400, { error: 'Request must include a JSON payload object.', code: 'INVALID_PAYLOAD' });
    }

    const operationId = typeof body.operationId === 'string' && body.operationId.length <= 128
      ? body.operationId.trim()
      : (typeof req.headers['x-relay-operation-id'] === 'string' ? req.headers['x-relay-operation-id'].trim().slice(0, 128) : '');
    const applicationId = typeof body.applicationId === 'string' ? body.applicationId.trim().slice(0, 80) : 'cellar-relay-web';
    const formId = typeof body.formId === 'string' ? body.formId.trim().slice(0, 80) : 'default';
    const clientCreatedAt = typeof body.clientCreatedAt === 'string' ? body.clientCreatedAt.slice(0, 40) : null;

    const payloadHash = computePayloadHash({ formId, applicationId, payload });
    const store = getStore();

    try {
      const result = await store.reserveAndCreate({
        idempotencyKey,
        operationId,
        applicationId,
        formId,
        payloadHash,
        payloadSummary: summarizePayload(payload),
        clientCreatedAt,
      });

      if (result.outcome === 'in_progress') {
        return sendJson(res, 409, {
          error: 'A request with this Idempotency-Key is currently being processed.',
          code: 'REQUEST_IN_PROGRESS',
          idempotencyKey,
        }, { 'Retry-After': '2' });
      }

      if (result.outcome === 'conflict') {
        return sendJson(res, 409, {
          error: 'Idempotency key reuse conflict: the payload does not match the original request.',
          code: 'IDEMPOTENCY_CONFLICT',
          idempotencyKey,
          originalOperationId: result.existing.operationId,
          originalAcceptedAt: result.existing.acceptedAt,
        });
      }

      if (result.outcome === 'replay') {
        return sendJson(res, 200, {
          ok: true,
          idempotentReplay: true,
          receiptId: result.existing.receiptId,
          operationId: result.existing.operationId,
          idempotencyKey: result.existing.idempotencyKey,
          acceptedAt: result.existing.acceptedAt,
          status: result.existing.status,
          persistence: store.persistence,
          payloadSummary: result.existing.payloadSummary,
          notice: store.persistence === 'ephemeral-memory'
            ? 'Original receipt returned from ephemeral serverless memory. Configure Supabase for durable cross-instance idempotency.'
            : 'Original receipt returned without duplicate write.',
        });
      }

      return sendJson(res, 201, {
        ok: true,
        idempotentReplay: false,
        receiptId: result.record.receiptId,
        operationId: result.record.operationId,
        idempotencyKey: result.record.idempotencyKey,
        acceptedAt: result.record.acceptedAt,
        status: result.record.status,
        persistence: store.persistence,
        payloadSummary: result.record.payloadSummary,
        notice: store.persistence === 'ephemeral-memory'
          ? 'Accepted in ephemeral serverless memory. Configure Supabase for durable cross-instance storage.'
          : 'Accepted and recorded durably.',
      });
    } catch {
      return sendJson(res, 503, {
        error: 'Relay submission store is temporarily unavailable. Safe to retry with the same Idempotency-Key.',
        code: 'STORE_UNAVAILABLE',
      }, { 'Retry-After': '5' });
    }
  };
}

export default buildSubmitHandler();
