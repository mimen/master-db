/**
 * Installs Metro's web async chunk loader before any lazy surface evaluates `.preload()`.
 * When `post-export.ts` has deferred an async-only `__common` chunk via `<meta name="comma-common-chunk">`,
 * loads it in parallel with the first requested async chunk so all shared module definitions are registered
 * before any async chunk's factory executes.
 */
const cache = new Map<string, Promise<void>>();

function loadScript(bundlePath: string): Promise<void> {
  const url = /^https?:\/\//.test(bundlePath)
    ? bundlePath
    : new URL(bundlePath.startsWith("/") ? bundlePath : `/${bundlePath}`, window.location.origin).toString();
  const cached = cache.get(url);
  if (cached) return cached;
  const promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.onload = () => {
      script.remove();
      resolve();
    };
    script.onerror = () => {
      script.remove();
      cache.delete(url);
      reject(new Error(`Failed to load chunk ${url}`));
    };
    document.head.appendChild(script);
  });
  cache.set(url, promise);
  return promise;
}

function commonChunkHref(): string | null {
  if (typeof document === "undefined") return null;
  return document.querySelector('meta[name="comma-common-chunk"]')?.getAttribute("content") ?? null;
}

export function loadBundleAsync(bundlePath: string): Promise<void> {
  const common = commonChunkHref();
  if (!common || common === bundlePath) return loadScript(bundlePath);
  return Promise.all([loadScript(common), loadScript(bundlePath)]).then(() => undefined);
}

export function resetAsyncRequireCacheForTest(): void {
  cache.clear();
}

export function installAsyncRequire(): boolean {
  const prefix = (globalThis as { __METRO_GLOBAL_PREFIX__?: string }).__METRO_GLOBAL_PREFIX__ ?? "";
  (globalThis as Record<string, unknown>)[`${prefix}__loadBundleAsync`] = loadBundleAsync;
  return true;
}

export const asyncRequireInstalled = installAsyncRequire();
