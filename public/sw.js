/* PrescSOS Service Worker — Offline-First com Auto-Update
 * Versão gerenciada automaticamente por scripts/bump_sw_version.py
 */
const CACHE_NAME = 'prescsos-v136';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './download.html',
  './pcr.html',
  './fluxograma-pcr.html',
  './apoio-diagnostico.html',
  './manifest.json',
  './version.json',
  './assets/icon-192.png',
  './assets/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(
        PRECACHE_ASSETS.map((url) => new Request(url, { cache: 'reload' }))
      )
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
      .then(() =>
        self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      )
      .then((clients) => {
        clients.forEach((client) => {
          client.postMessage({
            type: 'PRESCSOS_SW_ACTIVATED',
            version: CACHE_NAME
          });
        });
      })
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'GET_VERSION' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: CACHE_NAME });
  }
});

function shouldBypassCache(url) {
  if (url.origin !== self.location.origin) return true;
  const path = url.pathname.toLowerCase();
  // Evita armazenar PDFs grandes (ex.: prescsos-guia.pdf) ou pacotes ZIP no cache do SW
  if (path.includes('/releases/') || path.endsWith('.pdf') || path.endsWith('.zip')) {
    return true;
  }
  return false;
}

function fetchWithTimeout(request, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('network-timeout')), timeoutMs);
    fetch(request)
      .then((response) => {
        clearTimeout(timer);
        resolve(response);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (shouldBypassCache(url)) return;

  // version.json: sempre network-first para detecção rápida de novas versões
  if (url.pathname.endsWith('/version.json') || url.pathname.endsWith('version.json')) {
    event.respondWith(
      fetch(request, { cache: 'no-store' })
        .then((resp) => {
          if (resp && resp.status === 200) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return resp;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  // Navegações (HTML): network-first com timeout curto para abrir instantaneamente em Wi-Fi instável ou offline
  if (request.mode === 'navigate') {
    event.respondWith(
      fetchWithTimeout(request, 3000)
        .then((resp) => {
          if (resp && resp.status === 200) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return resp;
        })
        .catch(() =>
          caches.match(request).then((cached) => cached || caches.match('./index.html'))
        )
    );
    return;
  }

  // Demais assets estáticos: stale-while-revalidate (instantâneo + atualização em segundo plano)
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((resp) => {
          if (resp && resp.status === 200 && resp.type === 'basic') {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return resp;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
