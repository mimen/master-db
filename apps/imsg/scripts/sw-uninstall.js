// Self-removing replacement service worker for Comma.
// Publish as client/dist/sw.js (with scripts/publish-sw-uninstall.sh) to clear a broken cached shell.
const CACHE_PREFIX = "comma-shell-";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX)).map((key) => caches.delete(key))))
      .then(() => self.registration.unregister())
      .then(() => self.clients.matchAll({ type: "window" }))
      .then((clients) => Promise.all(
        clients.map((client) => (typeof client.navigate === "function" ? client.navigate(client.url).catch(() => undefined) : undefined)),
      )),
  );
});
