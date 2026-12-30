/**
 * Cellar Relay — Optional Opt-In AI Assistant Endpoint
 *
 * Strictly opt-in: answers questions using Anthropic Claude, OpenRouter, or
 * Vercel AI Gateway ONLY when a server-side API key is configured. Falls back
 * cleanly and honestly to the local rules-based answer engine
 * (mode: "local-fallback"). Never persists prompts or logs user text.
 */
import { createRateLimiter, getClientKey, resolveAllowedOrigin } from '../../server/relay-store.mjs';
import { answerLocalQuestion } from '../../deploy/pages/relay/relay-ai.js';

const limiter = createRateLimiter({ maxRequests: 25, windowMs: 60000 });
const MAX_BODY = 8192;

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let raw = req.body;
  if (raw === undefined) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw Object.assign(new Error('Question too large.'), { status: 413 });
      chunks.push(chunk);
    }
    raw = Buffer.concat(chunks);
  }
  if (typeof raw === 'string' || Buffer.isBuffer(raw)) {
    if (Buffer.byteLength(raw) > MAX_BODY) throw Object.assign(new Error('Question too large.'), { status: 413 });
    raw = JSON.parse(raw.toString('utf8'));
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Object.assign(new Error('Expected JSON object.'), { status: 400 });
  }
  return raw;
}

export function buildAiHandler({ env = process.env, fetchImpl = globalThis.fetch, rateLimiter = limiter } = {}) {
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
      return sendJson(res, 429, { error: 'Too many AI requests. Wait briefly and retry.', retryAfterSec: limit.retryAfterSec });
    }

    let body;
    try {
      body = await readBody(req);
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.message });
    }

    const question = typeof body.question === 'string' ? body.question.trim() : '';
    if (!question || question.length > 1000) {
      return sendJson(res, 400, { error: 'Enter a question between 1 and 1,000 characters.' });
    }

    const context = body.context && typeof body.context === 'object' ? {
      networkStatus: String(body.context.networkStatus || '').slice(0, 32),
      draftCount: Number(body.context.draftCount) || 0,
      queueCount: Number(body.context.queueCount) || 0,
    } : {};

    const anthropicKey = env.ANTHROPIC_API_KEY?.trim();
    const openRouterKey = env.OPENROUTER_API_KEY?.trim();
    const gatewayKey = env.AI_GATEWAY_API_KEY?.trim();

    if (!anthropicKey && !openRouterKey && !gatewayKey) {
      const local = answerLocalQuestion(question, context);
      return sendJson(res, 200, { ok: true, mode: 'local-fallback', provider: 'relay-local-engine', reply: local.reply });
    }

    const systemPrompt = 'You are Relay Intelligence, a concise engineering assistant for Cellar Relay (offline-first draft recovery, IndexedDB, network health monitoring, idempotent queues with SHA-256 hashing, AES-GCM-256 vault, CLI, OpenAPI). Be honest about browser limits. Never invent features or claim encryption unless using the AES-GCM vault.';
    const userPrompt = `${question}\n\n(Optional non-sensitive metadata: network=${context.networkStatus || 'unknown'}, drafts=${context.draftCount}, queue=${context.queueCount})`;

    try {
      let response;
      let provider;
      if (anthropicKey) {
        provider = 'anthropic';
        const model = env.CELLAR_RELAY_AI_MODEL?.trim() || 'claude-sonnet-4-20250514';
        response = await fetchImpl('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'x-api-key': anthropicKey,
            'anthropic-version': '2023-06-01',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            max_tokens: 400,
            system: systemPrompt,
            messages: [{ role: 'user', content: userPrompt }],
          }),
        });
      } else {
        provider = openRouterKey ? 'openrouter' : 'vercel-ai-gateway';
        const endpoint = openRouterKey
          ? 'https://openrouter.ai/api/v1/chat/completions'
          : 'https://ai-gateway.vercel.sh/v1/chat/completions';
        const apiKey = openRouterKey || gatewayKey;
        const model = env.CELLAR_RELAY_AI_MODEL?.trim() || (openRouterKey ? 'openrouter/free' : 'openai/gpt-4o-mini');
        response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            max_tokens: 400,
            temperature: 0.2,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
          }),
        });
      }
      if (!response.ok) {
        const local = answerLocalQuestion(question, context);
        return sendJson(res, 200, { ok: true, mode: 'local-fallback', provider: 'relay-local-engine', reply: local.reply });
      }
      const data = await response.json();
      const reply = provider === 'anthropic'
        ? data?.content?.[0]?.text?.trim()
        : data?.choices?.[0]?.message?.content?.trim();
      if (!reply) {
        const local = answerLocalQuestion(question, context);
        return sendJson(res, 200, { ok: true, mode: 'local-fallback', provider: 'relay-local-engine', reply: local.reply });
      }
      return sendJson(res, 200, { ok: true, mode: 'cloud', provider, reply });
    } catch {
      const local = answerLocalQuestion(question, context);
      return sendJson(res, 200, { ok: true, mode: 'local-fallback', provider: 'relay-local-engine', reply: local.reply });
    }
  };
}

export default buildAiHandler();
