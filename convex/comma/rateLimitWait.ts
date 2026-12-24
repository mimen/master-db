/** Waits in a row before a rate limit counts as a used-up quota. */
const QUICK_WAITS = 10;
const LONG_WAIT_MS = 10 * 60_000;

/**
 * How long work that met a rate limit waits. It is never given up: nothing would queue it again, and a limit always
 * ends. Once one outlasts the quick waits, it asks every ten minutes instead.
 */
export function rateLimitWait(waitsSoFar: number, askedMs: number): number {
  return waitsSoFar < QUICK_WAITS ? askedMs : Math.max(askedMs, LONG_WAIT_MS);
}
