// Service worker: keeps the app usable when the shop loses its connection.
const CACHE = 'pos-shell-v5';
const SHELL = [
  '/', '/index.html', '/styles.css', '/manifest.webmanifest', '/icon.svg',
  '/js/app.js', '/js/sale.js', '/js/screens.js', '/js/returns.js',
  '/js/credit.js', '/js/ops.js', '/js/api.js', '/js/util.js',
  '/js/cart-keys.js', '/js/invoices.js',
  '/fonts/plex-arabic-400.woff2', '/fonts/plex-arabic-500.woff2',
  '/fonts/plex-arabic-600.woff2', '/fonts/plex-arabic-700.woff2',
  '/fonts/plex-latin-400.woff2', '/fonts/plex-latin-500.woff2',
  '/fonts/plex-latin-600.woff2', '/fonts/plex-latin-700.woff2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;

  // API: always live. If it fails the app shows offline mode and queues the sale.
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => caches.match('/index.html'))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request).then((res) => {
        if (res && res.ok) caches.open(CACHE).then((c) => c.put(request, res.clone()));
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
