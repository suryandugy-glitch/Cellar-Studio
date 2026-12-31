/**
 * Cellar Relay — Persistent IndexedDB Storage Adapter
 *
 * Stores drafts, queued submissions, receipts, network history, and local
 * settings in the browser's IndexedDB. Includes an identical in-memory
 * adapter for Node.js tests and environments where IndexedDB is unavailable.
 */

export const DB_NAME = 'cellar-relay-db';
export const DB_VERSION = 1;
export const STORES = Object.freeze({
  drafts: 'drafts',
  queue: 'queue',
  receipts: 'receipts',
  history: 'history',
  settings: 'settings',
  meta: 'meta',
});

export class RelayStorageError extends Error {
  constructor(message, code = 'STORAGE_ERROR', cause = null) {
    super(message);
    this.name = 'RelayStorageError';
    this.code = code;
    this.cause = cause;
  }
}

export function isQuotaError(error) {
  if (!error) return false;
  return error.name === 'QuotaExceededError'
    || error.name === 'NS_ERROR_DOM_QUOTA_REACHED'
    || error.code === 22
    || error.code === 1014
    || error.code === 'QUOTA_EXCEEDED';
}

export class MemoryStorageAdapter {
  constructor({ simulateQuota = false } = {}) {
    this.kind = 'memory';
    this.simulateQuota = simulateQuota;
    this.stores = new Map();
    for (const store of Object.values(STORES)) {
      this.stores.set(store, new Map());
    }
  }

  _store(name) {
    const map = this.stores.get(name);
    if (!map) throw new RelayStorageError(`Unknown store: ${name}`, 'UNKNOWN_STORE');
    return map;
  }

  async open() { return this; }

  async put(storeName, record) {
    if (this.simulateQuota) {
      throw new RelayStorageError('Local storage quota exceeded.', 'QUOTA_EXCEEDED');
    }
    if (!record || record.id === undefined) {
      throw new RelayStorageError('Record must include an id property.', 'INVALID_RECORD');
    }
    this._store(storeName).set(String(record.id), structuredClone(record));
    return record;
  }

  async putMany(storeName, records) {
    if (!Array.isArray(records) || !records.length) return [];
    if (this.simulateQuota) {
      throw new RelayStorageError('Local storage quota exceeded.', 'QUOTA_EXCEEDED');
    }
    const map = this._store(storeName);
    for (const record of records) {
      if (!record || record.id === undefined) {
        throw new RelayStorageError('Record must include an id property.', 'INVALID_RECORD');
      }
      map.set(String(record.id), structuredClone(record));
    }
    return records;
  }

  async get(storeName, id) {
    const value = this._store(storeName).get(String(id));
    return value === undefined ? null : structuredClone(value);
  }

  async getAll(storeName) {
    return Array.from(this._store(storeName).values(), item => structuredClone(item));
  }

  async delete(storeName, id) {
    this._store(storeName).delete(String(id));
  }

  async deleteMany(storeName, ids) {
    if (!Array.isArray(ids) || !ids.length) return 0;
    const map = this._store(storeName);
    let removed = 0;
    for (const id of ids) {
      if (map.delete(String(id))) removed++;
    }
    return removed;
  }

  async clear(storeName) {
    this._store(storeName).clear();
  }

  async clearAll() {
    for (const map of this.stores.values()) map.clear();
  }

  async estimateUsage() {
    let bytes = 0;
    for (const map of this.stores.values()) {
      for (const value of map.values()) {
        bytes += JSON.stringify(value).length * 2;
      }
    }
    return { usage: bytes, quota: null, persistent: false, kind: this.kind };
  }
}

export class IndexedDBAdapter {
  constructor(dbName = DB_NAME, version = DB_VERSION) {
    this.kind = 'indexeddb';
    this.dbName = dbName;
    this.version = version;
    this.dbPromise = null;
  }

  isSupported() {
    return typeof globalThis.indexedDB !== 'undefined';
  }

  open() {
    if (!this.isSupported()) {
      return Promise.reject(new RelayStorageError('IndexedDB is unavailable in this browser.', 'INDEXEDDB_UNAVAILABLE'));
    }
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open(this.dbName, this.version);
      request.onupgradeneeded = event => {
        const db = event.target.result;
        for (const name of Object.values(STORES)) {
          if (!db.objectStoreNames.contains(name)) {
            const store = db.createObjectStore(name, { keyPath: 'id' });
            if (name === STORES.drafts) {
              store.createIndex('formId', 'formId', { unique: false });
              store.createIndex('updatedAt', 'updatedAt', { unique: false });
            } else if (name === STORES.queue) {
              store.createIndex('status', 'status', { unique: false });
              store.createIndex('idempotencyKey', 'idempotencyKey', { unique: true });
              store.createIndex('createdAt', 'createdAt', { unique: false });
            } else if (name === STORES.history) {
              store.createIndex('at', 'at', { unique: false });
            }
          }
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        this.dbPromise = null;
        reject(new RelayStorageError('Could not open IndexedDB storage.', 'INDEXEDDB_OPEN_FAILED', request.error));
      };
      request.onblocked = () => {
        reject(new RelayStorageError('IndexedDB upgrade is blocked by another open tab.', 'INDEXEDDB_BLOCKED'));
      };
    });
    return this.dbPromise;
  }

  async _run(storeName, mode, operation) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(storeName, mode);
      } catch (error) {
        reject(new RelayStorageError('Failed to start storage transaction.', 'TRANSACTION_FAILED', error));
        return;
      }
      const store = tx.objectStore(storeName);
      let req;
      try {
        req = operation(store);
      } catch (error) {
        reject(isQuotaError(error)
          ? new RelayStorageError('Local storage quota exceeded. Export or delete old drafts to free space.', 'QUOTA_EXCEEDED', error)
          : new RelayStorageError('Storage operation failed.', 'OPERATION_FAILED', error));
        return;
      }
      let resultValue;
      if (req) {
        req.onsuccess = () => { resultValue = req.result; };
        req.onerror = () => {
          const err = req.error;
          reject(isQuotaError(err)
            ? new RelayStorageError('Local storage quota exceeded. Export or delete old drafts to free space.', 'QUOTA_EXCEEDED', err)
            : new RelayStorageError(err?.message || 'Storage request failed.', 'REQUEST_FAILED', err));
        };
      }
      tx.oncomplete = () => resolve(resultValue);
      tx.onerror = () => {
        const err = tx.error;
        reject(isQuotaError(err)
          ? new RelayStorageError('Local storage quota exceeded. Export or delete old drafts to free space.', 'QUOTA_EXCEEDED', err)
          : new RelayStorageError(err?.message || 'Storage transaction failed.', 'TRANSACTION_FAILED', err));
      };
      tx.onabort = () => {
        const err = tx.error;
        reject(isQuotaError(err)
          ? new RelayStorageError('Local storage quota exceeded. Export or delete old drafts to free space.', 'QUOTA_EXCEEDED', err)
          : new RelayStorageError('Storage transaction aborted.', 'TRANSACTION_ABORTED', err));
      };
    });
  }

  async put(storeName, record) {
    await this._run(storeName, 'readwrite', store => store.put(record));
    return record;
  }

  async putMany(storeName, records) {
    if (!Array.isArray(records) || !records.length) return [];
    await this._run(storeName, 'readwrite', store => {
      for (const record of records) {
        store.put(record);
      }
      return null;
    });
    return records;
  }

  async get(storeName, id) {
    const value = await this._run(storeName, 'readonly', store => store.get(String(id)));
    return value === undefined ? null : value;
  }

  async getAll(storeName) {
    const value = await this._run(storeName, 'readonly', store => store.getAll());
    return Array.isArray(value) ? value : [];
  }

  async delete(storeName, id) {
    await this._run(storeName, 'readwrite', store => store.delete(String(id)));
  }

  async deleteMany(storeName, ids) {
    if (!Array.isArray(ids) || !ids.length) return 0;
    await this._run(storeName, 'readwrite', store => {
      for (const id of ids) {
        store.delete(String(id));
      }
      return null;
    });
    return ids.length;
  }

  async clear(storeName) {
    await this._run(storeName, 'readwrite', store => store.clear());
  }

  async clearAll() {
    for (const storeName of Object.values(STORES)) {
      await this.clear(storeName);
    }
  }

  async estimateUsage() {
    let persistent = false;
    if (typeof globalThis.navigator?.storage?.estimate === 'function') {
      try {
        const { usage = 0, quota = null } = await globalThis.navigator.storage.estimate();
        if (typeof globalThis.navigator?.storage?.persisted === 'function') {
          persistent = await globalThis.navigator.storage.persisted();
        }
        return { usage, quota, persistent, kind: this.kind };
      } catch {
        // Fallback below
      }
    }
    const drafts = await this.getAll(STORES.drafts).catch(() => []);
    const queue = await this.getAll(STORES.queue).catch(() => []);
    const approx = JSON.stringify({ drafts, queue }).length * 2;
    return { usage: approx, quota: null, persistent, kind: this.kind };
  }
}

export function createDefaultStorage() {
  if (typeof globalThis.indexedDB !== 'undefined') {
    return new IndexedDBAdapter();
  }
  return new MemoryStorageAdapter();
}
