// Retires the service worker the app registered here when it lived at the site root. (The app now
// has its own in app/.) Browsers that still have the old one fetch this as its update; it then
// deletes the old caches and unregisters itself. The homepage doesn't register a service worker.

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(removeOldCaches().then(() => self.registration.unregister()));
});

// The app's caches have the same name prefix on the same origin. Its worker only ever stores URLs
// under app/, so anything else in a cache marks it as an old one. (Empty: the app may be installing.)
async function removeOldCaches() {
  const app = new URL("app/", self.registration.scope).href;
  for (const name of await caches.keys()) {
    if (!name.startsWith("viber-offline-")) continue;
    const urls = (await (await caches.open(name)).keys()).map((request) => request.url);
    if (urls.some((url) => !url.startsWith(app))) await caches.delete(name);
  }
}
