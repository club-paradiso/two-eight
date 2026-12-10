/* Two-Eight service worker. Generated from scripts/sw.template.js by scripts/build-sw.mjs: edit the template. */
const VERSION = '__VERSION__';
const SHELL = `two-eight-shell-${VERSION}`;
const STATIC = 'two-eight-static-v1'; // content-hashed files: safe to keep across versions
const RUNTIME_ASSETS = 'two-eight-runtime-assets-v1'; // MediaPipe WASM + pose models (versioned by file name)

/** Screens that must open with no network. Query strings (studio?id=) are ignored when matching. */
const ROUTES = ['/', '/library', '/import', '/studio', '/progress', '/settings'];
const EXTRA = ['/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png'];

const STATIC_RE = /\/_next\/static\/[^"'\s)]+/g;

async function precache() {
  const cache = await caches.open(SHELL);
  const staticCache = await caches.open(STATIC);
  const assets = new Set();
  for (const route of ROUTES) {
    const res = await fetch(route, { cache: 'no-cache', credentials: 'same-origin' });
    if (!res.ok) throw new Error(`precache ${route}: ${res.status}`);
    const html = await res.clone().text();
    for (const match of html.match(STATIC_RE) || []) assets.add(match.replace(/\\u0026/g, '&'));
    await cache.put(route, res);
  }
  await Promise.all(EXTRA.map((url) => cache.add(url).catch(() => undefined)));
  // The JS/CSS chunks the pages reference, so the first offline launch works too.
  await Promise.all(
    [...assets].map(async (url) => {
      if (await staticCache.match(url)) return;
      const res = await fetch(url).catch(() => null);
      if (res && res.ok) await staticCache.put(url, res);
    }),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL, STATIC, RUNTIME_ASSETS]);
      for (const key of await caches.keys()) if (key.startsWith('two-eight-') && !keep.has(key)) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function routeKey(url) {
  const path = url.pathname.replace(/\/$/, '') || '/';
  return ROUTES.includes(path) ? path : null;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Never touch other origins (YouTube, Supabase), the API, or partial (range) media requests.
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (request.headers.has('range')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const key = routeKey(url);
        try {
          const res = await fetch(request);
          if (key && res.ok) {
            const cache = await caches.open(SHELL);
            await cache.put(key, res.clone());
          }
          return res;
        } catch (error) {
          const cache = await caches.open(SHELL);
          const cached = (key && (await cache.match(key))) || (await cache.match('/'));
          if (cached) return cached;
          throw error;
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(cacheFirst(STATIC, request));
    return;
  }
  if (url.pathname.startsWith('/mediapipe/') || url.pathname.startsWith('/models/')) {
    event.respondWith(cacheFirst(RUNTIME_ASSETS, request));
    return;
  }
  if (url.pathname.startsWith('/icons/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(cacheFirst(SHELL, request));
  }
});

async function cacheFirst(name, request) {
  const cache = await caches.open(name);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type === 'basic') await cache.put(request, res.clone());
  return res;
}
