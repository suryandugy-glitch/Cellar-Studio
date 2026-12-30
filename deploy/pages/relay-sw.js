/**
 * Cellar Relay — Service Worker (Offline App Shell Cache)
 *
 * Caches ONLY static application shell assets for offline launch.
 * Never caches API requests, submission payloads, or user credentials.
 */

const CACHE_NAME = 'cellar-relay-shell-v1';
const APP_SHELL = [
  './relay.html',
  './relay-app.html',
  './relay-offline.html',
  './relay.css',
  './relay-icon.svg',
  './relay-manifest.webmanifest',
  './relay-landing.js',
  './relay-app.js',
  './logo.svg',
  './company-pages.css',
  './company-pages.js',
  './theme-system.css',
  './theme-system.js',
  './studio-maximal.css',
  './studio-footer.css',
  './studio-motion.css',
  './relay/relay-client.js',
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
      // Cache individually so one optional asset never breaks offline installation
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
  if (url.origin !== self.location.origin) return;
  // Never cache API endpoints
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response.ok && (url.pathname.endsWith('/relay.html') || url.pathname.endsWith('/relay-app.html'))) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) return cached;
          return caches.match('./relay-offline.html');
        })
    );
    return;
  }

  // Static shell assets: cache-first with background refresh
  event.respondWith(
    caches.match(request).then(cached => {
      const networkFetch = fetch(request)
        .then(response => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
