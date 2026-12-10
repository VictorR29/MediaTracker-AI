/*
 * MediaTracker AI service worker.
 *
 * Scope of the deal: this worker is responsible for making the app shell and its
 * own static assets available offline. It is NOT allowed to change what happens
 * to a request the app makes to a server.
 *
 * That boundary is enforced in `handleFetch`: only same-origin GET requests are
 * touched, and every one of them is app-owned. The AniList GraphQL call, the
 * TVmaze lookups, the Gemini requests through @google/genai and every cover
 * image are cross-origin, so they are handed back to the browser untouched. A
 * POST is never cached because it is never intercepted at all.
 */

const VERSION = 'v18';

const SHELL_CACHE = `mediatracker-shell-${VERSION}`;
const ASSET_CACHE = `mediatracker-assets-${VERSION}`;

/*
 * Enough to boot the app with no network. The hashed bundles under /assets are
 * deliberately absent: their names change on every build, so listing them here
 * would break the install on the next deploy. They are cached on first use.
 */
const SHELL_FILES = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  const keep = new Set([SHELL_CACHE, ASSET_CACHE]);

  event.waitUntil(
    caches
      .keys()
      // Older versions of this worker left their own caches behind.
      .then((keys) => Promise.all(keys.filter((key) => !keep.has(key)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

/** Build output plus the files that live in the app root. */
const isOwnAsset = (url) =>
  url.pathname.startsWith('/assets/') || /\.(png|svg|webp|ico|woff2?)$/i.test(url.pathname);

/*
 * Hashed bundles from old deploys are never requested again, so they would pile
 * up forever. A phone that runs out of storage loses the whole origin's data,
 * offline cache included, so the cache is capped instead. Keys keep insertion
 * order, which makes the eviction oldest-first.
 */
const MAX_ASSETS = 60;

const trimCache = (cacheName, max) => {
  caches
    .open(cacheName)
    .then(async (cache) => {
      const keys = await cache.keys();
      if (keys.length <= max) return;
      await Promise.all(keys.slice(0, keys.length - max).map((key) => cache.delete(key)));
    })
    .catch(() => {});
};

const putIn = (cacheName, request, response, max) => {
  // A failed write (quota, private mode) must never break the response: the
  // browser already has the bytes, only the offline copy is lost.
  caches
    .open(cacheName)
    .then((cache) => cache.put(request, response))
    .then(() => max && trimCache(cacheName, max))
    .catch(() => {});
};

const networkFirstShell = async (event) => {
  try {
    const response = await fetch(event.request);
    // The Vercel rewrite answers every route with index.html, so this copy is
    // valid for any navigation: offline, every route boots the same shell and
    // the router restores the path from the URL.
    putIn(SHELL_CACHE, './index.html', response.clone());
    return response;
  } catch {
    const cached = (await caches.match('./index.html')) || (await caches.match('./'));
    return cached || Response.error();
  }
};

const cacheFirstAsset = async (event) => {
  const cached = await caches.match(event.request);
  if (cached) return cached;

  const response = await fetch(event.request);
  // Only a complete, same-origin 200 is worth keeping.
  if (response.ok && response.type === 'basic') {
    putIn(ASSET_CACHE, event.request, response.clone(), MAX_ASSETS);
  }
  return response;
};

const handleFetch = (event) => {
  const { request } = event;

  // Anything that is not a GET is somebody else's request: never cached, never
  // rewritten. This is what keeps every API call byte-identical to before.
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Cross-origin is out of scope by design: AniList, TVmaze, Gemini and the
  // cover CDNs must behave exactly as they do without this worker.
  if (url.origin !== self.location.origin) return;

  // Navigating to a route: fresh copy when the network answers, cached shell
  // when it does not. Network first is what makes a new deploy visible.
  if (request.mode === 'navigate') {
    event.respondWith(networkFirstShell(event));
    return;
  }

  if (!isOwnAsset(url)) return;

  event.respondWith(cacheFirstAsset(event));
};

self.addEventListener('fetch', handleFetch);
