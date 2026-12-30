import { createRelayStore, isValidKey } from '../../server/relay-store.mjs';

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

export function buildStatusHandler({ getStore = createRelayStore } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return sendJson(res, 405, { error: 'Method not allowed. Use GET.' });
    }

    const requestUrl = new URL(req.url, 'https://cellar.local');
    const key = (requestUrl.searchParams.get('key') || req.headers['idempotency-key'] || '').trim();
    if (!isValidKey(key)) {
      return sendJson(res, 400, { error: 'Provide a valid ?key=<idempotencyKey> query parameter.' });
    }

    const store = getStore();
    try {
      const record = await store.getByKey(key);
      if (!record) {
        return sendJson(res, 200, {
          found: false,
          idempotencyKey: key,
          persistence: store.persistence,
          message: store.persistence === 'ephemeral-memory'
            ? 'No record found in current ephemeral memory instance. It may have expired or hit a different serverless instance.'
            : 'No matching submission was recorded for this key.',
        });
      }
      return sendJson(res, 200, {
        found: true,
        idempotencyKey: key,
        persistence: store.persistence,
        receipt: {
          id: record.idempotencyKey,
          receiptId: record.receiptId,
          operationId: record.operationId,
          idempotencyKey: record.idempotencyKey,
          acceptedAt: record.acceptedAt,
          status: record.status,
          persistence: store.persistence,
          payloadSummary: record.payloadSummary,
        },
      });
    } catch {
      return sendJson(res, 503, { error: 'Status lookup is temporarily unavailable.' });
    }
  };
}

export default buildStatusHandler();
