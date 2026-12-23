/* Offline cache for the app shell.
   On every release bump V here AND the ?v= numbers on styles.css, console.css, console.js and app.js in index.html (they must match).
   Each release is saved as one matched set, so the page, styles and code never come from different releases. */
const V = 50;
const VERSION = 'kanchi-v' + V;
const MAPS = 'kanchi-maps';
const SHELL = ['./', `styles.css?v=${V}`, `app.js?v=${V}`, `console.css?v=${V}`, `console.js?v=${V}`, 'manifest.webmanifest', 'fonts/dot.woff2', 'fonts/chunk.woff2', 'fonts/title-latin.woff2', 'fonts/title-latin-ext.woff2', 'fonts/console-text-500.woff2', 'fonts/console-text-600.woff2', 'fonts/console-text-500-ext.woff2', 'fonts/console-title-600.woff2', 'fonts/console-title-700.woff2', 'fonts/console-title-600-ext.woff2', 'fonts/console-mono.woff2', 'fonts/console-kanji.woff2', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-180.png', 'icons/icon-maskable-512.png'];
const PAGE_WAIT = 3000; // how long to wait for a fresh page before using the saved one

self.addEventListener('install', e => {
  // All or nothing: if any file fails, this release isn't installed and the last good one keeps running.
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== MAPS).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const good = r => r && r.ok && r.type === 'basic';
const timeout = (p, ms) => Promise.race([p, new Promise(ok => setTimeout(() => ok(null), ms))]);
// Any saved copy, from this release or an older one still on the device
const anyCopy = req => caches.match(req, { ignoreSearch: true });

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return; // GitHub API and outside links go straight to the network

  // Offline maps: the map library, styles and label fonts come from the maps cache once a city is saved.
  // Map files themselves are read straight from that cache by the app (they're too big to pass through here).
  if (/\/(lib|maps)\//.test(url.pathname)) {
    if (/\.pmtiles$/.test(url.pathname)) return;
    e.respondWith(caches.open(MAPS).then(async c => {
      const hit = await c.match(url.pathname.replace(/^.*?\/(lib|maps)\//, '$1/'));
      return hit || fetch(req);
    }));
    return;
  }

  // The page: try the network briefly so a new release shows up, otherwise use the saved page.
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const net = fetch(req, { cache: 'no-cache' }).catch(() => null);
      const fresh = await timeout(net, PAGE_WAIT);
      if (good(fresh)) return fresh;
      const saved = await caches.match('./', { cacheName: VERSION }) || await anyCopy(req) || await anyCopy('./');
      if (saved) return saved;
      return (await net) || Response.error(); // nothing saved yet: wait for the network
    })());
    return;
  }

  // Styles, code, fonts, icons: the saved copy of this exact file, else the network, else any older saved copy.
  // Nothing is refreshed file by file in the background; a new release arrives as a whole set in install.
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    const hit = await c.match(req);
    if (hit) return hit;
    try {
      const r = await fetch(req);
      if (good(r) && url.search) c.put(req, r.clone()); // versioned files (?v=) from a newer page are safe to keep
      if (r.ok) return r;
      return (await anyCopy(req)) || r;
    } catch (err) {
      const old = await anyCopy(req);
      if (old) return old;
      throw err;
    }
  })());
});
