import test from 'node:test';
import assert from 'node:assert/strict';

import { MemoryRelayStore } from '../server/relay-store.mjs';
import { buildHealthHandler } from '../api/relay/health.mjs';
import { buildSubmitHandler } from '../api/relay/submit.mjs';
import { buildStatusHandler } from '../api/relay/status.mjs';

function makeRes() {
  const headers = new Map();
  let body = '';
  return {
    statusCode: 200,
    setHeader: (k, v) => headers.set(k.toLowerCase(), v),
    getHeader: (k) => headers.get(k.toLowerCase()),
    end: (chunk = '') => { body += chunk; },
    json: () => JSON.parse(body),
  };
}

test('health endpoint returns ok and honest persistence mode', async () => {
  const store = new MemoryRelayStore({ records: new Map(), locks: new Set() });
  const handler = buildHealthHandler({ getStore: () => store });
  const res = makeRes();
  await handler({ method: 'GET', url: '/api/relay/health', headers: {} }, res);
  assert.equal(res.statusCode, 200);
  const data = res.json();
  assert.equal(data.ok, true);
  assert.equal(data.service, 'cellar-relay');
  assert.equal(data.persistence, 'ephemeral-memory');
});

test('submit API enforces idempotency create (201), replay (200), conflict (409), and validation (400)', async () => {
  const store = new MemoryRelayStore({ records: new Map(), locks: new Set() });
  const submit = buildSubmitHandler({ getStore: () => store });
  const status = buildStatusHandler({ getStore: () => store });

  // Missing key -> 400
  const bad = makeRes();
  await submit({
    method: 'POST',
    url: '/api/relay/submit',
    headers: { 'content-type': 'application/json' },
    body: { payload: { msg: 'hi' } },
  }, bad);
  assert.equal(bad.statusCode, 400);

  // First submit -> 201 Created
  const r1 = makeRes();
  await submit({
    method: 'POST',
    url: '/api/relay/submit',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'rlk_integration_001' },
    body: { operationId: 'op_001', formId: 'demo', applicationId: 'test', payload: { msg: 'hello' } },
  }, r1);
  assert.equal(r1.statusCode, 201);
  const d1 = r1.json();
  assert.equal(d1.idempotentReplay, false);
  assert.equal(store.count(), 1);

  // Duplicate key + identical payload -> 200 replay, still only 1 stored record
  const r2 = makeRes();
  await submit({
    method: 'POST',
    url: '/api/relay/submit',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'rlk_integration_001' },
    body: { operationId: 'op_001', formId: 'demo', applicationId: 'test', payload: { msg: 'hello' } },
  }, r2);
  assert.equal(r2.statusCode, 200);
  const d2 = r2.json();
  assert.equal(d2.idempotentReplay, true);
  assert.equal(d2.receiptId, d1.receiptId);
  assert.equal(store.count(), 1);

  // Duplicate key + conflicting payload -> 409 Conflict
  const r3 = makeRes();
  await submit({
    method: 'POST',
    url: '/api/relay/submit',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'rlk_integration_001' },
    body: { operationId: 'op_002', formId: 'demo', applicationId: 'test', payload: { msg: 'TAMPERED' } },
  }, r3);
  assert.equal(r3.statusCode, 409);
  assert.equal(r3.json().code, 'IDEMPOTENCY_CONFLICT');

  // Status lookup verifies accepted submission
  const st = makeRes();
  await status({ method: 'GET', url: '/api/relay/status?key=rlk_integration_001', headers: {} }, st);
  assert.equal(st.statusCode, 200);
  assert.equal(st.json().found, true);
  assert.equal(st.json().receipt.receiptId, d1.receiptId);

  // Simulated 503 fault header returns Retry-After
  const fault = makeRes();
  await submit({
    method: 'POST',
    url: '/api/relay/submit',
    headers: { 'content-type': 'application/json', 'x-relay-demo-mode': '503' },
    body: { payload: {} },
  }, fault);
  assert.equal(fault.statusCode, 503);
  assert.equal(fault.getHeader('retry-after'), '3');
});

test('concurrent lock returns in_progress 409 without duplicate insert', async () => {
  const locks = new Set(['rlk_locked_key']);
  const store = new MemoryRelayStore({ records: new Map(), locks });
  const submit = buildSubmitHandler({ getStore: () => store });
  const res = makeRes();
  await submit({
    method: 'POST',
    url: '/api/relay/submit',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'rlk_locked_key' },
    body: { payload: { a: 1 } },
  }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().code, 'REQUEST_IN_PROGRESS');
  assert.equal(res.getHeader('retry-after'), '2');
});
