/* Two-Eight service worker. Generated from scripts/sw.template.js by scripts/build-sw.mjs: edit the template. */
const VERSION = '__VERSION__';
/** Mount point ("" on a server, "/two-eight" on GitHub Pages) and whether routes end in a slash (static export). */
const BASE = '__BASE__';
const TRAILING = '__TRAILING__' === '1';
const SHELL = `two-eight-shell-${VERSION}`;
const STATIC = 'two-eight-static-v1'; // content-hashed files: safe to keep across versions
const RUNTIME_ASSETS = 'two-eight-runtime-assets-v1'; // MediaPipe WASM + pose models (versioned by file name)

/** Screens that must open with no network. Query strings (studio?id=) are ignored when matching. */
const ROUTES = ['/', '/library', '/import', '/studio', '/progress', '/settings'];
const EXTRA = ['/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png'].map(
  (path) => BASE + path,
);

/** The URL a route is fetched from and cached under. */
function routeUrl(route) {
  return route === '/' ? `${BASE}/` : `${BASE}${route}${TRAILING ? '/' : ''}`;
}

const STATIC_RE = /\/_next\/static\/[^"'\s)]+/g;

async function precache() {
  const cache = await caches.open(SHELL);
  const staticCache = await caches.open(STATIC);
  const assets = new Set();
  for (const route of ROUTES) {
    const target = routeUrl(route);
    const res = await fetch(target, { cache: 'no-cache', credentials: 'same-origin' });
    if (!res.ok) throw new Error(`precache ${target}: ${res.status}`);
    const html = await res.clone().text();
    for (const match of html.match(STATIC_RE) || []) assets.add(BASE + match.replace(/\\u0026/g, '&'));
    await cache.put(target, res);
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

/** Path inside the app (base removed), or null when the request is outside our mount point. */
function appPath(url) {
  if (!BASE) return url.pathname;
  if (url.pathname === BASE) return '/';
  return url.pathname.startsWith(`${BASE}/`) ? url.pathname.slice(BASE.length) : null;
}

function routeKey(path) {
  const clean = path.replace(/\/$/, '') || '/';
  return ROUTES.includes(clean) ? routeUrl(clean) : null;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Never touch other origins (YouTube, Supabase), the API, or partial (range) media requests.
  if (url.origin !== self.location.origin) return;
  const path = appPath(url);
  if (path === null) return;
  if (path.startsWith('/api/')) return;
  if (request.headers.has('range')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const key = routeKey(path);
        try {
          const res = await fetch(request);
          if (key && res.ok) {
            const cache = await caches.open(SHELL);
            await cache.put(key, res.clone());
          }
          return res;
        } catch (error) {
          const cache = await caches.open(SHELL);
          const cached = (key && (await cache.match(key))) || (await cache.match(routeUrl('/')));
          if (cached) return cached;
          throw error;
        }
      })(),
    );
    return;
  }

  if (path.startsWith('/_next/static/')) {
    event.respondWith(cacheFirst(STATIC, request));
    return;
  }
  if (path.startsWith('/mediapipe/') || path.startsWith('/models/')) {
    event.respondWith(cacheFirst(RUNTIME_ASSETS, request));
    return;
  }
  if (path.startsWith('/icons/') || path === '/manifest.webmanifest') {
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
