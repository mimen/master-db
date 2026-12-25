const MIN_RETRY_AFTER_SECONDS = 1;
const MAX_RETRY_AFTER_SECONDS = 3600;

/**
 * Parses an HTTP Retry-After header (delta-seconds or HTTP-date) into a safe, bounded delay in seconds.
 * Falls back when the header is absent, malformed, or non-finite so a scheduler delay is never NaN.
 */
export function parseRetryAfterSeconds(header: string | null | undefined, fallback = 30): number {
  const safeFallback = Number.isFinite(fallback) ? Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(MIN_RETRY_AFTER_SECONDS, Math.ceil(fallback))) : 30;
  const trimmed = header?.trim();
  if (!trimmed) return safeFallback;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds)) return Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(MIN_RETRY_AFTER_SECONDS, Math.ceil(seconds)));
    return safeFallback;
  }
  if (/^-/.test(trimmed)) return safeFallback;
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    const seconds = Math.ceil((timestamp - Date.now()) / 1000);
    return Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(MIN_RETRY_AFTER_SECONDS, seconds));
  }
  return safeFallback;
}
