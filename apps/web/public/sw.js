// Apka PG service worker: makes the app open fast and lets it be installed on phones and computers.
// It keeps only the app's own files (page, scripts, styles, fonts, icons) on the device.
// Money and tenant data (/api/…) are NEVER stored here: they always come live from the server.
const CACHE = 'apka-pg-v1';
const SHELL = '/';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.add(SHELL))
      .catch(() => {}) // offline at install time: fine, it fills up on the next visit
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** Network first (so a new version shows at once), the saved copy if the network is down or slow. */
async function page(request) {
  const cache = await caches.open(CACHE);
  try {
    const live = await Promise.race([
      fetch(request),
      new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), 4000)),
    ]);
    if (live.ok) cache.put(SHELL, live.clone());
    return live;
  } catch {
    return (await cache.match(SHELL)) || fetch(request);
  }
}

/** Files whose name changes with every new version: the saved copy is always right. */
async function saved(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const live = await fetch(request);
  if (live.ok) cache.put(request, live.clone());
  return live;
}

/** Language files: the newest one when online, the saved copy when not. */
async function language(request, key) {
  const cache = await caches.open(CACHE);
  try {
    const live = await Promise.race([
      fetch(request),
      new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), 4000)),
    ]);
    if (live.ok) cache.put(key, live.clone());
    return live;
  } catch {
    return (await cache.match(key)) || fetch(request);
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // live data only, never stored
  if (request.mode === 'navigate') {
    event.respondWith(page(request));
    return;
  }
  if (url.pathname.startsWith('/i18n/')) {
    event.respondWith(language(request, url.pathname));
    return;
  }
  if (
    url.pathname.startsWith('/assets/') ||
    /^\/(icon[\w-]*\.(png|svg)|apple-touch-icon\.png|manifest\.webmanifest)$/.test(url.pathname)
  )
    event.respondWith(saved(request));
});
