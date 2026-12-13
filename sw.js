/* Offline cache for the app shell. Bump VERSION on every release. */
const VERSION = 'kanchi-v35';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'manifest.webmanifest', 'fonts/dot.woff2', 'fonts/chunk.woff2', 'fonts/title-latin.woff2', 'fonts/title-latin-ext.woff2', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-180.png', 'icons/icon-maskable-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== 'kanchi-maps').map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // GitHub API and outside links go straight to the network
  // Offline maps: the map library, styles and label fonts come from the maps cache once a city is saved.
  // Map files themselves are read straight from that cache by the app (they're too big to pass through here).
  if (/\/(lib|maps)\//.test(url.pathname)) {
    if (/\.pmtiles$/.test(url.pathname)) return;
    e.respondWith(caches.open('kanchi-maps').then(async c => {
      const hit = await c.match(url.pathname.replace(/^.*?\/(lib|maps)\//, '$1/'));
      return hit || fetch(e.request);
    }));
    return;
  }
  // App shell: serve from cache, refresh in the background so the next open has the latest version
  e.respondWith(caches.open(VERSION).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
