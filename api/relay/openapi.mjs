/**
 * Cellar Relay — Live OpenAPI 3.1 Specification Endpoint
 *
 * Returns the complete machine-readable OpenAPI 3.1 JSON contract for all
 * Cellar Relay REST endpoints directly from serverless memory (zero disk read).
 */

export const OPENAPI_SPEC = Object.freeze({
  openapi: '3.1.0',
  info: {
    title: 'Cellar Relay API',
    version: '5.1.0',
    description: 'Idempotent submission, batch flushing, bulk status verification, stateless draft intelligence/redaction, metrics, and opt-in AI endpoints for Cellar Relay.',
    license: { name: 'MIT', url: 'https://opensource.org/licenses/MIT' },
  },
  servers: [
    { url: 'https://cellar-csv.vercel.app', description: 'Hosted demo instance (Cellar Studio)' },
    { url: 'http://127.0.0.1:4173', description: 'Local dev / background daemon server' },
  ],
  paths: {
    '/api/relay/health': {
      get: { summary: 'Connectivity & persistence health probe', responses: { 200: { description: 'Healthy' } } },
    },
    '/api/relay/stats': {
      get: { summary: 'Privacy-safe instance metrics, boolean AI provider status, and endpoint list', responses: { 200: { description: 'Metrics JSON' } } },
    },
    '/api/relay/openapi': {
      get: { summary: 'Live OpenAPI 3.1 JSON specification', responses: { 200: { description: 'OpenAPI 3.1 JSON' } } },
    },
    '/api/relay/submit': {
      post: {
        summary: 'Submit payload idempotently',
        parameters: [
          { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 8, maxLength: 128 } },
          { name: 'X-Relay-Demo-Mode', in: 'header', required: false, schema: { type: 'string', enum: ['503', '429'] } },
        ],
        responses: {
          201: { description: 'Created' },
          200: { description: 'Idempotent replay' },
          400: { description: 'Invalid key or JSON' },
          409: { description: 'Conflict or in-progress' },
          429: { description: 'Rate limited' },
          503: { description: 'Transient outage' },
        },
      },
    },
    '/api/relay/batch': {
      post: {
        summary: 'Submit up to 25 idempotent items in a single round-trip',
        responses: {
          200: { description: 'All items created/replayed' },
          207: { description: 'Partial conflicts/failures (inspect per-item results)' },
          400: { description: 'Invalid batch' },
          429: { description: 'Rate limited' },
        },
      },
    },
    '/api/relay/status': {
      get: {
        summary: 'Check whether a single Idempotency-Key was accepted',
        parameters: [{ name: 'key', in: 'query', required: true, schema: { type: 'string', minLength: 8, maxLength: 128 } }],
        responses: { 200: { description: 'Lookup result' }, 400: { description: 'Invalid key' } },
      },
    },
    '/api/relay/verify': {
      post: {
        summary: 'Bulk-verify up to 50 idempotency keys in one request',
        responses: { 200: { description: 'Bulk lookup results' }, 400: { description: 'Invalid keys array' }, 429: { description: 'Rate limited' } },
      },
    },
    '/api/relay/analyze': {
      post: {
        summary: 'Stateless draft analyzer, secret redactor, failure triage, and canonical SHA-256 hasher',
        responses: { 200: { description: 'Result for mode (analyze | redact | triage | hash)' }, 400: { description: 'Invalid input' }, 429: { description: 'Rate limited' } },
      },
    },
    '/api/relay/ai': {
      post: {
        summary: 'Optional opt-in AI Q&A (Anthropic, OpenAI, Groq, Gemini, OpenRouter, Vercel AI Gateway, or honest local-fallback)',
        responses: { 200: { description: 'Reply with explicit mode and provider' }, 400: { description: 'Invalid question' }, 429: { description: 'Rate limited' } },
      },
    },
  },
});

export function buildOpenApiHandler() {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: 'Method not allowed.' }));
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (req.method === 'HEAD') return res.end();
    res.end(JSON.stringify(OPENAPI_SPEC, null, 2));
  };
}

export default buildOpenApiHandler();
