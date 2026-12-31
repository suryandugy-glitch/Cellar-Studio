/**
 * Cellar Relay — Standalone Service Worker (Offline App Shell + Background Sync)
 *
 * - Caches ONLY static application shell assets. Never caches /api/* requests.
 * - Supports Background Sync (`cellar-relay-flush`) and Periodic Background Sync
 *   (`cellar-relay-bg-sync`) to safely flush queued `safeToRetry` same-origin
 *   submissions directly from IndexedDB even when tabs are closed.
 */

const CACHE_NAME = 'cellar-relay-shell-v24';
const DB_NAME = 'cellar-relay-db';
const DB_VERSION = 1;
const SYNC_TAG = 'cellar-relay-flush';
const PERIODIC_SYNC_TAG = 'cellar-relay-bg-sync';

const APP_SHELL = [
  './relay.html',
  './relay-app.html',
  './relay-offline.html',
  './relay.css',
  './relay-icon.svg',
  './relay-icon-192.png',
  './relay-icon-512.png',
  './relay-icon-maskable-512.png',
  './relay-manifest.webmanifest',
  './relay-theme.js',
  './relay-privacy.js',
  './relay-landing.js',
  './relay-app.js',
  './relay/relay-client.js',
  './relay/background-manager.js',
  './relay/transfer-capsule.js',
  './relay/qr-svg.js',
  './relay/crypto-vault.js',
  './relay/relay-ai.js',
  './relay/csv-import.js',
  './relay/relay-state-machine.js',
  './relay/sensitive-fields.js',
  './relay/idempotency-manager.js',
  './relay/retry-engine.js',
  './relay/indexeddb-adapter.js',
  './relay/draft-manager.js',
  './relay/network-monitor.js',
  './relay/queue-manager.js',
  './relay/recovery-manager.js',
  './relay/network-simulator.js',
];

function openRelayDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

function idbGetAll(db, storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => reject(req.error);
  });
}

function idbGet(db, storeName, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(db, storeName, record) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(record);
    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error);
  });
}

function broadcastSyncUpdate(meta = {}) {
  if (typeof BroadcastChannel === 'function') {
    try {
      const ch = new BroadcastChannel('cellar-relay-sync');
      ch.postMessage({ type: 'queue-updated', source: 'service-worker-bg-sync', ...meta });
      ch.close();
    } catch { /* ignore */ }
  }
}

async function notifyIfAllowed(settings, deliveredCount) {
  if (!settings?.backgroundNotifications || deliveredCount <= 0) return;
  if (typeof self.registration?.showNotification !== 'function') return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    await self.registration.showNotification('Cellar Relay — Background Sync', {
      body: `Delivered ${deliveredCount} queued submission${deliveredCount === 1 ? '' : 's'} safely.`,
      icon: './relay-icon-192.png',
      badge: './relay-icon-192.png',
      tag: 'cellar-relay-bg-delivered',
      renotify: false,
      data: { url: './relay-app.html#queue' },
    });
  } catch { /* ignore notification errors */ }
}

function isSameOriginEndpoint(endpoint) {
  try {
    const parsed = new URL(endpoint || '/api/relay/submit', self.location.origin);
    return parsed.origin === self.location.origin ? parsed.href : null;
  } catch {
    return null;
  }
}

async function flushSafeQueueInBackground(source = 'sync') {
  let db;
  let delivered = 0;
  let attempted = 0;
  let settings = {};
  try {
    db = await openRelayDb();
    const settingsRecord = await idbGet(db, 'settings', 'relay-settings').catch(() => null);
    settings = settingsRecord?.values || {};
    const items = await idbGetAll(db, 'queue');
    const nowMs = Date.now();
    const eligible = items
      .filter(item => {
        if (!item || item.safeToRetry !== true || item.simulated) return false;
        if (item.status === 'QUEUED') return true;
        if (item.status === 'RETRY_WAIT') {
          return !item.nextRetryAt || Date.parse(item.nextRetryAt) <= nowMs;
        }
        return false;
      })
      .sort((a, b) => {
        const rank = { high: 0, normal: 1, low: 2 };
        return (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1);
      });

    const processBgItem = async (item) => {
      const targetUrl = isSameOriginEndpoint(item.endpoint);
      if (!targetUrl) return;
      attempted++;
      const nowIso = new Date().toISOString();
      const sending = {
        ...item,
        status: 'SENDING',
        updatedAt: nowIso,
        transitions: [...(item.transitions || []), { from: item.status, to: 'SENDING', at: nowIso, reason: `bg-${source}` }],
      };
      await idbPut(db, 'queue', sending);

      const controller = new AbortController();
      const timeoutMs = Math.max(3000, Math.min(30000, Number(settings.timeoutMs) || 10000));
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(targetUrl, {
          method: item.method || 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Idempotency-Key': item.idempotencyKey,
            'X-Relay-Operation-Id': item.operationId,
          },
          body: JSON.stringify({
            operationId: item.operationId,
            applicationId: item.applicationId,
            formId: item.formId,
            payload: item.payload,
            clientCreatedAt: item.createdAt,
            simulated: false,
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        const doneAt = new Date().toISOString();

        if (response.ok) {
          const data = await response.json().catch(() => ({}));
          const receipt = {
            id: `rcp_${item.operationId}`,
            operationId: item.operationId,
            idempotencyKey: item.idempotencyKey,
            receiptId: data.receiptId || `bg_${Date.now()}`,
            acceptedAt: data.acceptedAt || doneAt,
            idempotentReplay: Boolean(data.idempotentReplay),
            persistence: data.persistence || 'server',
            simulated: false,
            status: response.status,
          };
          await idbPut(db, 'receipts', receipt).catch(() => {});
          await idbPut(db, 'queue', {
            ...sending,
            status: 'DELIVERED',
            updatedAt: doneAt,
            lastError: '',
            receipt,
            transitions: [...sending.transitions, { from: 'SENDING', to: 'DELIVERED', at: doneAt, reason: `bg-${source}-ok` }],
          });
          delivered++;
        } else if ([408, 425, 429, 500, 502, 503, 504].includes(response.status)) {
          const retries = (item.retryCount || 0) + 1;
          const maxRetries = Number(item.maxRetries || settings.maxRetries || 5);
          const nextState = retries >= maxRetries ? 'FAILED' : 'RETRY_WAIT';
          const backoffMs = Math.min(30000, 1000 * (2 ** Math.max(0, retries - 1)));
          await idbPut(db, 'queue', {
            ...sending,
            status: nextState,
            retryCount: retries,
            nextRetryAt: nextState === 'RETRY_WAIT' ? new Date(Date.now() + backoffMs).toISOString() : null,
            updatedAt: doneAt,
            lastError: `Background sync received HTTP ${response.status}`,
            transitions: [...sending.transitions, { from: 'SENDING', to: nextState, at: doneAt, reason: `http-${response.status}` }],
          });
        } else {
          await idbPut(db, 'queue', {
            ...sending,
            status: 'FAILED',
            updatedAt: doneAt,
            lastError: `Background sync rejected with HTTP ${response.status}`,
            transitions: [...sending.transitions, { from: 'SENDING', to: 'FAILED', at: doneAt, reason: `http-${response.status}` }],
          });
        }
      } catch (err) {
        clearTimeout(timer);
        const failAt = new Date().toISOString();
        const isAbort = err?.name === 'AbortError';
        const nextState = isAbort ? 'STATUS_UNKNOWN' : 'RETRY_WAIT';
        await idbPut(db, 'queue', {
          ...sending,
          status: nextState,
          updatedAt: failAt,
          lastError: isAbort
            ? 'Background request timed out. Verify status before retrying.'
            : 'Device still offline during background sync; kept queued safely.',
          transitions: [...sending.transitions, { from: 'SENDING', to: nextState, at: failAt, reason: isAbort ? 'bg-timeout' : 'bg-offline' }],
        });
      }
    };

    // Process up to 3 same-origin items concurrently so background sync finishes inside the SW wake window.
    let cursor = 0;
    const workers = Array.from({ length: Math.min(3, eligible.length) }, async () => {
      while (cursor < eligible.length) {
        const item = eligible[cursor++];
        await processBgItem(item);
      }
    });
    await Promise.all(workers);

    if (attempted > 0) {
      broadcastSyncUpdate({ attempted, delivered, source });
      await notifyIfAllowed(settings, delivered);
    }
    return { attempted, delivered };
  } catch {
    return { attempted, delivered };
  } finally {
    db?.close?.();
  }
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      await Promise.allSettled(APP_SHELL.map(url => cache.add(url)));
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(key => key.startsWith('cellar-relay-shell-') && key !== CACHE_NAME).map(key => caches.delete(key)))
    )
  );
  self.clients.claim();
});

self.addEventListener('sync', event => {
  if (event.tag === SYNC_TAG) {
    event.waitUntil(flushSafeQueueInBackground('sync'));
  }
});

self.addEventListener('periodicsync', event => {
  if (event.tag === PERIODIC_SYNC_TAG) {
    event.waitUntil(
      fetch('./api/relay/health?bg=1', { cache: 'no-store' })
        .catch(() => null)
        .then(() => flushSafeQueueInBackground('periodicsync'))
    );
  }
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = event.notification.data?.url || './relay-app.html#queue';
  const hashIdx = target.indexOf('#');
  const tab = hashIdx !== -1 ? target.slice(hashIdx + 1) : 'queue';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clientList => {
      for (const client of clientList) {
        if ('focus' in client && client.url.includes('relay-app.html')) {
          try { client.postMessage({ type: 'RELAY_OPEN_TAB', tab }); } catch { /* ignore */ }
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});

self.addEventListener('message', event => {
  const data = event.data || {};
  if (data.type === 'RELAY_SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'RELAY_BG_FLUSH') {
    event.waitUntil(
      flushSafeQueueInBackground('manual').then(result => {
        if (event.ports?.[0]) event.ports[0].postMessage(result);
        else event.source?.postMessage({ type: 'RELAY_BG_FLUSH_RESULT', ...result });
      })
    );
  }
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response.ok && (url.pathname.endsWith('/relay.html') || url.pathname.endsWith('/relay-app.html') || url.pathname === '/')) {
            const copy = response.clone();
            const cacheKey = url.search ? `${url.origin}${url.pathname}` : request;
            caches.open(CACHE_NAME).then(cache => cache.put(cacheKey, copy)).catch(() => { });
          }
          return response;
        })
        .catch(async () =>
          (await caches.match(request)) ||
          (await caches.match(request, { ignoreSearch: true })) ||
          caches.match('./relay-offline.html')
        )
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => {
      const networkFetch = fetch(request)
        .then(response => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(request, copy)).catch(() => { });
          }
          return response;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
