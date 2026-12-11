/**
 * Installs Metro's web async chunk loader before any lazy surface evaluates `.preload()`.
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

export function installAsyncRequire(): boolean {
  const prefix = (globalThis as { __METRO_GLOBAL_PREFIX__?: string }).__METRO_GLOBAL_PREFIX__ ?? "";
  (globalThis as Record<string, unknown>)[`${prefix}__loadBundleAsync`] = loadScript;
  return true;
}

export const asyncRequireInstalled = installAsyncRequire();
