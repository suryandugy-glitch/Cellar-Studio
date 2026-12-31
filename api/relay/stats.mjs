/**
 * Cellar Relay — Privacy-Safe Instance Metrics & Capabilities API
 *
 * Exposes ONLY metadata counts, persistence mode, boolean AI provider
 * availability (never secrets or keys), and the live endpoint manifest.
 */
import { createRelayStore, resolveAllowedOrigin } from '../../server/relay-store.mjs';

export function buildStatsHandler({ getStore = createRelayStore, env = process.env } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const allowedOrigin = resolveAllowedOrigin(req, env);
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: 'Method not allowed.' }));
      return;
    }

    const store = getStore();
    let recordCount = null;
    if (typeof store.count === 'function') {
      try {
        const val = await store.count();
        recordCount = typeof val === 'number' && Number.isFinite(val) ? val : null;
      } catch {
        recordCount = null;
      }
    }
    const mem = typeof process.memoryUsage === 'function' ? process.memoryUsage() : null;
    const body = {
      ok: true,
      service: 'cellar-relay',
      version: '5.1.0',
      persistence: store.persistence,
      durable: store.persistence !== 'ephemeral-memory',
      storeReady: Boolean(store),
      recordCount,
      uptimeSec: Math.round(process.uptime?.() || 0),
      memoryMB: mem ? Math.round((mem.rss / (1024 * 1024)) * 10) / 10 : null,
      ts: new Date().toISOString(),
      supabaseConfigured: Boolean(env.CELLAR_SUPABASE_URL?.trim() && env.CELLAR_SUPABASE_SERVICE_ROLE_KEY?.trim()),
      corsAllowlistConfigured: Boolean(env.CELLAR_RELAY_ALLOWED_ORIGINS?.trim()),
      aiProvidersConfigured: {
        anthropic: Boolean(env.ANTHROPIC_API_KEY?.trim()),
        openai: Boolean(env.OPENAI_API_KEY?.trim()),
        groq: Boolean(env.GROQ_API_KEY?.trim()),
        gemini: Boolean(env.GEMINI_API_KEY?.trim()),
        openrouter: Boolean(env.OPENROUTER_API_KEY?.trim()),
        vercelAiGateway: Boolean(env.AI_GATEWAY_API_KEY?.trim()),
      },
      endpoints: [
        { method: 'GET', path: '/api/relay/health', summary: 'Health & persistence probe' },
        { method: 'GET', path: '/api/relay/stats', summary: 'Privacy-safe instance metrics & capabilities' },
        { method: 'GET', path: '/api/relay/openapi', summary: 'OpenAPI 3.1 JSON schema' },
        { method: 'POST', path: '/api/relay/submit', summary: 'Idempotent single submission' },
        { method: 'POST', path: '/api/relay/batch', summary: 'Idempotent batch submission (up to 25 items)' },
        { method: 'GET', path: '/api/relay/status', summary: 'Single key receipt status lookup' },
        { method: 'POST', path: '/api/relay/verify', summary: 'Bulk key status verification (up to 50 keys)' },
        { method: 'POST', path: '/api/relay/analyze', summary: 'Stateless analyze, redact, triage & hash API' },
        { method: 'POST', path: '/api/relay/ai', summary: 'Opt-in cloud AI Q&A with local fallback' },
      ],
    };

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (req.method === 'HEAD') return res.end();
    res.end(JSON.stringify(body));
  };
}

export default buildStatsHandler();
