import { createRelayStore } from '../../server/relay-store.mjs';

export function buildHealthHandler({ getStore = createRelayStore } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: 'Method not allowed.' }));
      return;
    }

    const store = getStore();
    const body = {
      ok: true,
      service: 'cellar-relay',
      version: '5.0.0',
      uptimeSec: Math.round(process.uptime?.() || 0),
      storeReady: Boolean(store),
      ts: new Date().toISOString(),
      persistence: store.persistence,
    };

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(JSON.stringify(body));
  };
}

export default buildHealthHandler();
