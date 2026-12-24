const CACHE_PREFIX = "aki-exm-portal-";
const CACHE_NAME = "aki-exm-portal-v4";
const NETWORK_TIMEOUT_MS = 3000;

const PORTAL_ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./manifest.json",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png",
];

const PORTAL_PATHS = new Set([
  "/",
  "/index.html",
  "/style.css",
  "/app.js",
  "/manifest.json",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
]);

function fetchWithTimeout(request, timeoutMs) {
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(request, { cache: "no-cache", signal: controller.signal }).finally(() => {
    clearTimeout(timerId);
  });
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        PORTAL_ASSETS.map((asset) =>
          fetch(new Request(asset, { cache: "reload" })).then((response) => {
            if (response && response.ok) {
              return cache.put(asset, response);
            }
          })
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Sub-apps under /<repo>/ are left untouched so their own routing/SW work independently.
  if (!PORTAL_PATHS.has(url.pathname)) return;

  const normalizedUrl = new URL(url.pathname, self.location.origin).href;

  event.respondWith(
    fetchWithTimeout(event.request, NETWORK_TIMEOUT_MS)
      .then((response) => {
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(normalizedUrl, clone));
        }
        return response;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(normalizedUrl);
        if (cached) return cached;

        if (event.request.mode === "navigate" || url.pathname === "/") {
          const fallback = await cache.match(new URL("/index.html", self.location.origin).href);
          if (fallback) return fallback;
        }
        return new Response("オフラインのためページを読み込めませんでした。", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      })
  );
});
