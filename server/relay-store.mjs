/**
 * Cellar Relay — Idempotent Submission Store
 *
 * Supports durable PostgreSQL persistence through Supabase REST API when
 * CELLAR_SUPABASE_URL and CELLAR_SUPABASE_SERVICE_ROLE_KEY are configured.
 * Falls back cleanly to an atomic in-memory Map clearly flagged as
 * persistence: "ephemeral-memory" so deployments never pretend ephemeral
 * memory is durable storage.
 */

import { createHash, randomUUID } from 'node:crypto';

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  return '{' + Object.keys(value)
    .sort()
    .filter(k => value[k] !== undefined)
    .map(k => JSON.stringify(k) + ':' + canonicalJson(value[k]))
    .join(',') + '}';
}

export function computePayloadHash(payload) {
  return createHash('sha256').update(canonicalJson(payload ?? {})).digest('hex');
}

export function isValidKey(key) {
  return typeof key === 'string' && key.length >= 8 && key.length <= 128 && /^[A-Za-z0-9_.:-]+$/.test(key);
}

const memoryRecords = new Map();
const memoryLocks = new Set();

export class MemoryRelayStore {
  constructor({ records = memoryRecords, locks = memoryLocks } = {}) {
    this.records = records;
    this.locks = locks;
    this.persistence = 'ephemeral-memory';
  }

  async getByKey(idempotencyKey) {
    const rec = this.records.get(idempotencyKey);
    return rec ? structuredClone(rec) : null;
  }

  async reserveAndCreate({ idempotencyKey, operationId, applicationId, formId, payloadHash, payloadSummary, clientCreatedAt }) {
    if (this.locks.has(idempotencyKey)) {
      return { outcome: 'in_progress' };
    }
    const existing = this.records.get(idempotencyKey);
    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        return { outcome: 'conflict', existing: structuredClone(existing) };
      }
      return { outcome: 'replay', existing: structuredClone(existing) };
    }

    // Synchronous atomic section in Node's single-threaded event loop
    this.locks.add(idempotencyKey);
    try {
      const acceptedAt = new Date().toISOString();
      const record = {
        receiptId: `rcpt_${randomUUID()}`,
        operationId: operationId || `op_${randomUUID()}`,
        idempotencyKey,
        applicationId: applicationId || 'cellar-relay-web',
        formId: formId || 'default',
        payloadHash,
        payloadSummary,
        clientCreatedAt: clientCreatedAt || acceptedAt,
        acceptedAt,
        status: 'DELIVERED',
        persistence: this.persistence,
      };
      this.records.set(idempotencyKey, record);
      return { outcome: 'created', record: structuredClone(record) };
    } finally {
      this.locks.delete(idempotencyKey);
    }
  }

  count() {
    return this.records.size;
  }
}

export class SupabaseRelayStore {
  constructor({ url, serviceRoleKey, table = 'relay_submissions', fetchImpl = globalThis.fetch }) {
    this.url = url.replace(/\/+$/, '');
    this.serviceRoleKey = serviceRoleKey;
    this.table = table;
    this.fetchImpl = fetchImpl;
    this.persistence = 'supabase-postgres';
  }

  _headers(extra = {}) {
    return {
      apikey: this.serviceRoleKey,
      Authorization: `Bearer ${this.serviceRoleKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...extra,
    };
  }

  _toRecord(row) {
    return {
      receiptId: row.receipt_id,
      operationId: row.operation_id,
      idempotencyKey: row.idempotency_key,
      applicationId: row.application_id,
      formId: row.form_id,
      payloadHash: row.payload_hash,
      payloadSummary: row.payload_summary || {},
      clientCreatedAt: row.client_created_at,
      acceptedAt: row.accepted_at,
      status: row.status || 'DELIVERED',
      persistence: this.persistence,
    };
  }

  async getByKey(idempotencyKey) {
    const endpoint = `${this.url}/rest/v1/${encodeURIComponent(this.table)}?idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&select=*&limit=1`;
    const response = await this.fetchImpl(endpoint, { method: 'GET', headers: this._headers() });
    if (!response.ok) {
      throw new Error(`Supabase lookup failed (${response.status})`);
    }
    const rows = await response.json();
    return Array.isArray(rows) && rows[0] ? this._toRecord(rows[0]) : null;
  }

  async reserveAndCreate({ idempotencyKey, operationId, applicationId, formId, payloadHash, payloadSummary, clientCreatedAt }) {
    const existing = await this.getByKey(idempotencyKey);
    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        return { outcome: 'conflict', existing };
      }
      return { outcome: 'replay', existing };
    }

    const acceptedAt = new Date().toISOString();
    const row = {
      receipt_id: `rcpt_${randomUUID()}`,
      operation_id: operationId || `op_${randomUUID()}`,
      idempotency_key: idempotencyKey,
      application_id: applicationId || 'cellar-relay-web',
      form_id: formId || 'default',
      payload_hash: payloadHash,
      payload_summary: payloadSummary,
      client_created_at: clientCreatedAt || acceptedAt,
      accepted_at: acceptedAt,
      status: 'DELIVERED',
    };

    // Unique constraint on idempotency_key prevents duplicate concurrent writes atomically.
    const endpoint = `${this.url}/rest/v1/${encodeURIComponent(this.table)}`;
    const response = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: this._headers({ Prefer: 'return=representation' }),
      body: JSON.stringify(row),
    });

    if (response.status === 409) {
      const winner = await this.getByKey(idempotencyKey);
      if (!winner) return { outcome: 'in_progress' };
      return winner.payloadHash !== payloadHash
        ? { outcome: 'conflict', existing: winner }
        : { outcome: 'replay', existing: winner };
    }

    if (!response.ok) {
      throw new Error(`Supabase insert failed (${response.status})`);
    }

    const rows = await response.json();
    const inserted = Array.isArray(rows) && rows[0] ? this._toRecord(rows[0]) : this._toRecord(row);
    return { outcome: 'created', record: inserted };
  }
}

export function createRelayStore(env = process.env) {
  const url = env.CELLAR_SUPABASE_URL?.trim();
  const serviceRoleKey = env.CELLAR_SUPABASE_SERVICE_ROLE_KEY?.trim();
  const table = env.CELLAR_RELAY_TABLE?.trim() || 'relay_submissions';
  if (url && serviceRoleKey && /^https:\/\//.test(url)) {
    return new SupabaseRelayStore({ url, serviceRoleKey, table });
  }
  return new MemoryRelayStore();
}
