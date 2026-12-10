/*
 * MediaTracker AI service worker.
 *
 * Scope of the deal: this worker makes the app shell, its own static assets and
 * the cover art available offline. It is NOT allowed to change what happens to
 * a request the app makes to a server.
 *
 * That boundary is enforced in `handleFetch`: a non-GET is never intercepted,
 * and of the cross-origin traffic only image requests to the known cover hosts
 * are touched. The AniList GraphQL call, the TVmaze lookups and the Gemini
 * requests through @google/genai are neither cached nor rewritten, and a
 * cross-origin image from any other host is left alone too.
 */

const VERSION = 'v19';

const SHELL_CACHE = `mediatracker-shell-${VERSION}`;
const ASSET_CACHE = `mediatracker-assets-${VERSION}`;
const IMAGE_CACHE = `mediatracker-covers-${VERSION}`;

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
  const keep = new Set([SHELL_CACHE, ASSET_CACHE, IMAGE_CACHE]);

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

/*
 * Cover art is the only cross-origin thing worth keeping: without it the
 * library is a grid of empty boxes as soon as the phone loses signal.
 *
 * The list is an allowlist of the hosts the app actually gets art from, not a
 * general rule, so no third party starts getting mirrored because it happens to
 * serve an image.
 */
const COVER_HOSTS = ['anilist.co', 'tvmaze.com', 'img2mw.xyz', 'manhwaweb.com'];

const isCoverUrl = (url) =>
  COVER_HOSTS.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`));

/** Covers are small on average, but a library is not: 120 is roughly 15MB. */
const MAX_IMAGES = 120;

/*
 * Hosts that refused a CORS fetch. Kept for the lifetime of the worker: once a
 * host says no, asking again on every cover would double the requests for good.
 */
const hostsWithoutCors = new Set();

/*
 * Asks for the cover in CORS mode on purpose. An opaque response is padded
 * heavily against the storage quota, so a few hundred covers stored opaquely
 * can cost more quota than the rest of the origin put together. A host that
 * does not allow CORS is served exactly as the page asked for it, just not
 * cached.
 */
const fetchCover = async (request, url) => {
  if (!hostsWithoutCors.has(url.hostname)) {
    try {
      const response = await fetch(url.href, { mode: 'cors', credentials: 'omit' });
      if (response.ok) return response;
    } catch {
      // Fall through to the plain request below.
    }
    hostsWithoutCors.add(url.hostname);
  }

  return fetch(request);
};

const cacheFirstCover = async (request, url) => {
  const cached = await caches.match(request, { cacheName: IMAGE_CACHE });
  if (cached) return cached;

  const response = await fetchCover(request, url);

  // Only a readable response is stored: an opaque one has no status to check
  // and would sit in the quota at a cost the bytes do not justify.
  if (response.ok && response.type !== 'opaque') {
    putIn(IMAGE_CACHE, request, response.clone(), MAX_IMAGES);
  }

  return response;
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

  // Cross-origin is out of scope by design: AniList, TVmaze and Gemini calls
  // must behave exactly as they do without this worker. The single exception is
  // cover art, which is fetched as an image and only ever read back as one.
  if (url.origin !== self.location.origin) {
    if (request.destination !== 'image' || !isCoverUrl(url)) return;
    event.respondWith(cacheFirstCover(request, url));
    return;
  }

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
