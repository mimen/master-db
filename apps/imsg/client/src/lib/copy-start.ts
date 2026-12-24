const START_AFTER_MS = 3_000;

let started = false;

/**
 * Starts the device's own copy of the messages (src/device-copy) once the list has loaded and the page has settled.
 * Its code loads here, after the first paint. Nothing reads it yet: it fills, and follows the server.
 */
export function startCopySoon(): void {
  if (started || typeof document === "undefined" || typeof Worker === "undefined") return;
  started = true;
  const timer = setTimeout(() => {
    void Promise.all([import("./identity"), import("@/device-copy/link")])
      .then(([{ convexClient }, { startCopy }]) => startCopy(convexClient))
      .catch(() => {
        // Without its chunk there is no copy, and the app works as it did.
      });
  }, START_AFTER_MS);
  if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }
}
