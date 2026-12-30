/**
 * Cellar Relay — Standalone Service Worker (Offline App Shell Cache)
 * Caches ONLY static application shell assets. Never caches /api/* requests.
 */

const CACHE_NAME = 'cellar-relay-shell-v15';
const APP_SHELL = [
  './relay.html',
  './relay-app.html',
  './relay-offline.html',
  './relay.css',
  './relay-icon.svg',
  './relay-manifest.webmanifest',
  './relay-theme.js',
  './relay-privacy.js',
  './relay-landing.js',
  './relay-app.js',
  './relay/relay-client.js',
  './relay/crypto-vault.js',
  './relay/relay-ai.js',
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
            caches.open(CACHE_NAME).then(cache => cache.put(request, copy)).catch(() => { });
          }
          return response;
        })
        .catch(async () => (await caches.match(request)) || caches.match('./relay-offline.html'))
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
