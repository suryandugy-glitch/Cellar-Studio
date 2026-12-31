/**
 * Cellar Relay — Optional Opt-In AI Assistant Endpoint
 *
 * Strictly opt-in: answers questions using Anthropic Claude, OpenAI, Groq,
 * Google Gemini, OpenRouter, or Vercel AI Gateway ONLY when a server-side
 * API key is configured. Falls back cleanly and honestly to the local
 * rules-based answer engine (mode: "local-fallback"). Never persists prompts
 * or logs user text.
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

function selectProvider(env) {
  const anthropicKey = env.ANTHROPIC_API_KEY?.trim();
  if (anthropicKey) return { id: 'anthropic', key: anthropicKey, model: env.CELLAR_RELAY_AI_MODEL?.trim() || 'claude-sonnet-4-20250514' };
  const openaiKey = env.OPENAI_API_KEY?.trim();
  if (openaiKey) return { id: 'openai', key: openaiKey, endpoint: 'https://api.openai.com/v1/chat/completions', model: env.CELLAR_RELAY_AI_MODEL?.trim() || 'gpt-4o-mini' };
  const groqKey = env.GROQ_API_KEY?.trim();
  if (groqKey) return { id: 'groq', key: groqKey, endpoint: 'https://api.groq.com/openai/v1/chat/completions', model: env.CELLAR_RELAY_AI_MODEL?.trim() || 'llama-3.1-8b-instant' };
  const geminiKey = env.GEMINI_API_KEY?.trim();
  if (geminiKey) return { id: 'gemini', key: geminiKey, model: env.CELLAR_RELAY_AI_MODEL?.trim() || 'gemini-2.0-flash' };
  const openRouterKey = env.OPENROUTER_API_KEY?.trim();
  if (openRouterKey) return { id: 'openrouter', key: openRouterKey, endpoint: 'https://openrouter.ai/api/v1/chat/completions', model: env.CELLAR_RELAY_AI_MODEL?.trim() || 'openrouter/free' };
  const gatewayKey = env.AI_GATEWAY_API_KEY?.trim();
  if (gatewayKey) return { id: 'vercel-ai-gateway', key: gatewayKey, endpoint: 'https://ai-gateway.vercel.sh/v1/chat/completions', model: env.CELLAR_RELAY_AI_MODEL?.trim() || 'openai/gpt-4o-mini' };
  return null;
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

    const provider = selectProvider(env);
    if (!provider) {
      const local = answerLocalQuestion(question, context);
      return sendJson(res, 200, { ok: true, mode: 'local-fallback', provider: 'relay-local-engine', reply: local.reply });
    }

    const systemPrompt = 'You are Relay Intelligence, a concise engineering assistant for Cellar Relay (offline-first draft recovery, IndexedDB, network health monitoring, idempotent single/batch queues with SHA-256 hashing, AES-GCM-256 vault, transfer capsules, CLI, OpenAPI). Be honest about browser limits. Never invent features or claim encryption unless using the AES-GCM vault or encrypted capsule.';
    const userPrompt = `${question}\n\n(Optional non-sensitive metadata: network=${context.networkStatus || 'unknown'}, drafts=${context.draftCount}, queue=${context.queueCount})`;

    try {
      let response;
      if (provider.id === 'anthropic') {
        response = await fetchImpl('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'x-api-key': provider.key,
            'anthropic-version': '2023-06-01',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: provider.model,
            max_tokens: 400,
            system: systemPrompt,
            messages: [{ role: 'user', content: userPrompt }],
          }),
        });
      } else if (provider.id === 'gemini') {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(provider.model)}:generateContent?key=${encodeURIComponent(provider.key)}`;
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: { maxOutputTokens: 400, temperature: 0.2 },
          }),
        });
      } else {
        response = await fetchImpl(provider.endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${provider.key}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: provider.model,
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
      const reply = provider.id === 'anthropic'
        ? data?.content?.[0]?.text?.trim()
        : provider.id === 'gemini'
          ? data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim()
          : data?.choices?.[0]?.message?.content?.trim();
      if (!reply) {
        const local = answerLocalQuestion(question, context);
        return sendJson(res, 200, { ok: true, mode: 'local-fallback', provider: 'relay-local-engine', reply: local.reply });
      }
      return sendJson(res, 200, { ok: true, mode: 'cloud', provider: provider.id, reply });
    } catch {
      const local = answerLocalQuestion(question, context);
      return sendJson(res, 200, { ok: true, mode: 'local-fallback', provider: 'relay-local-engine', reply: local.reply });
    }
  };
}

export default buildAiHandler();
