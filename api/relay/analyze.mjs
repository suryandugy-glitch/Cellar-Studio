/**
 * Cellar Relay — Stateless Draft Intelligence, Leak Guard & Hash API
 *
 * Modes:
 *   - "analyze" (default): summary, tags, priority, action items, readability, secret leak scan (counts only)
 *   - "redact": scrubs detected secrets/tokens/Luhn-valid cards locally without logging
 *   - "triage": explains a queue submission failure record with recovery checklist
 *   - "hash": computes canonical JSON + SHA-256 digest matching /api/relay/submit
 *
 * Strictly stateless: zero persistence, zero logging, Cache-Control: no-store.
 */
import { canonicalJson, computePayloadHash, createRateLimiter, getClientKey, resolveAllowedOrigin } from '../../server/relay-store.mjs';
import { analyzeDraft, redactSensitiveText, triageSubmissionFailure } from '../../deploy/pages/relay/relay-ai.js';

const MAX_BODY_BYTES = 32768;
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
      if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Body too large (max 32 KiB).'), { status: 413 });
      chunks.push(chunk);
    }
    raw = Buffer.concat(chunks);
  }
  if (typeof raw === 'string' || Buffer.isBuffer(raw)) {
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) throw Object.assign(new Error('Body too large (max 32 KiB).'), { status: 413 });
    try {
      raw = JSON.parse(raw.toString('utf8'));
    } catch {
      throw Object.assign(new Error('Malformed JSON body.'), { status: 400 });
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Object.assign(new Error('Expected JSON object.'), { status: 400 });
  }
  return raw;
}

export function buildAnalyzeHandler({ rateLimiter = defaultLimiter, env = process.env } = {}) {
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

    const mode = String(body.mode || 'analyze').toLowerCase();

    if (mode === 'hash') {
      if (body.payload === undefined) {
        return sendJson(res, 400, { error: 'Provide a "payload" value for mode "hash".' });
      }
      return sendJson(res, 200, {
        ok: true,
        mode: 'hash',
        canonical: canonicalJson(body.payload),
        sha256: computePayloadHash(body.payload),
      });
    }

    if (mode === 'triage') {
      if (!body.item || typeof body.item !== 'object') {
        return sendJson(res, 400, { error: 'Provide an "item" object with status/lastError for mode "triage".' });
      }
      return sendJson(res, 200, {
        ok: true,
        mode: 'triage',
        report: triageSubmissionFailure(body.item),
      });
    }

    const text = typeof body.text === 'string' ? body.text : '';
    if (!text.trim() || text.length > 20000) {
      return sendJson(res, 400, { error: 'Provide "text" between 1 and 20,000 characters.' });
    }

    if (mode === 'redact') {
      const redacted = redactSensitiveText(text);
      return sendJson(res, 200, { ok: true, mode: 'redact', ...redacted });
    }

    if (mode === 'analyze') {
      return sendJson(res, 200, { ok: true, ...analyzeDraft(text) });
    }

    return sendJson(res, 400, { error: `Unknown mode "${mode}". Use analyze, redact, triage, or hash.` });
  };
}

export default buildAnalyzeHandler();
