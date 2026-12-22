// Service worker Chika POS.
// Halaman (HTML) selalu diambil dari jaringan dulu supaya deploy baru
// langsung tampil; cache hanya cadangan saat offline. Aset statis
// Next.js yang immutable boleh cache-first. Versi cache dinaikkan
// setiap strategi berubah agar cache lama terhapus.
const CACHE_NAME = 'chika-pos-cache-v2';
const OFFLINE_URLS = ['/offline.html', '/manifest.json', '/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(OFFLINE_URLS)),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) =>
      Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name)),
      ),
    ),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // API tidak pernah di-cache.
  if (url.pathname.startsWith('/api/')) return;

  // Aset build immutable: cache-first aman karena nama file berubah
  // setiap deploy.
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
            return response;
          }),
      ),
    );
    return;
  }

  // Navigasi & halaman: jaringan dulu, cache hanya bila offline.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.status === 200 && request.mode === 'navigate') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        if (request.mode === 'navigate') return caches.match('/offline.html');
        throw new Error('offline');
      }),
  );
});
