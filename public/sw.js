// Kaekey offline service worker. (The "viber-offline-" cache prefix is kept so old caches still get cleaned up.)
// During `vite build`, PRECACHE_ASSETS and CACHE_NAME are populated with every emitted
// app asset (HTML, hashed JS/CSS, WASM cores, keyboard definitions, keycodes, icons).

const CACHE_NAME = "viber-offline-__VIBER_BUILD_HASH__";
const PRECACHE_ASSETS = /*__VIBER_PRECACHE__*/ [
  "./",
  "./index.html",
  "./manifest.webmanifest",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.startsWith("viber-offline-") && k !== CACHE_NAME)
          .map((k) => caches.delete(k)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept or cache the optional local Python server API.
  if (url.pathname.includes("/api/")) return;

  // Content-hashed Vite bundles under /assets/ are immutable: cache-first for instant loads.
  if (url.pathname.includes("/assets/")) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(request, copy));
        }
        return res;
      })),
    );
    return;
  }

  // HTML, JSON definitions, WASM, icons: network-first so updates arrive immediately when online,
  // with seamless offline fallback to the precached copy.
  event.respondWith(
    fetch(request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(request, copy));
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(request);
        if (hit) return hit;
        if (request.mode === "navigate") {
          const fallback = await caches.match("./index.html");
          if (fallback) return fallback;
        }
        return new Response("Offline", { status: 503, statusText: "Offline" });
      }),
  );
});
