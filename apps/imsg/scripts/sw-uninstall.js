// Self-removing replacement service worker for Comma.
// Publish as client/dist/sw.js (with scripts/publish-sw-uninstall.sh) to clear a broken cached shell.
const CACHE_PREFIX = "comma-shell-";

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith(CACHE_PREFIX)).map((key) => caches.delete(key).catch(() => undefined)),
      ))
      .catch(() => undefined)
      .then(() => self.clients.matchAll({ type: "window", includeUncontrolled: true }).catch(() => []))
      .then((clients) =>
        self.registration.unregister().then(() =>
          Promise.all(
            clients.map((client) => (typeof client.navigate === "function" ? client.navigate(client.url).catch(() => undefined) : undefined)),
          ),
        ),
      ),
  );
});
