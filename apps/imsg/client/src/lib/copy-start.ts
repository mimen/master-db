import { convexClient } from "./identity";

const START_AFTER_MS = 3_000;

let started = false;

/**
 * Starts the device's own copy of the messages (src/device-copy) once the list has loaded and the page has settled.
 * Its code loads here, after the first paint. Nothing reads it yet: it fills, and follows the server.
 */
export function startCopySoon(): void {
  if (started || typeof document === "undefined") return;
  started = true;
  setTimeout(() => {
    void import("@/device-copy/link").then(({ startCopy }) => startCopy(convexClient)).catch(() => {
      // Without its chunk there is no copy, and the app works as it did.
    });
  }, START_AFTER_MS);
}
