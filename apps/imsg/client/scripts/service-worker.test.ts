import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  collectPrecacheUrls,
  renderServiceWorker,
  renderUninstallServiceWorker,
  SW_ACTIVATE_MESSAGE,
  SW_CACHE_PREFIX,
  SW_NETWORK_NEXT_NAV_MESSAGE,
} from "./service-worker";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface FakeCache {
  readonly entries: Map<string, Response>;
  put(key: string, value: Response): Promise<void>;
  match(key: string): Promise<Response | undefined>;
}

function runWorkerScript(source: string, deps: {
  origin?: string;
  caches?: Map<string, Map<string, Response>>;
  failPutAt?: (url: string) => boolean;
  failOpen?: boolean;
  failKeys?: boolean;
  fetcher: (input: Request | string, init?: RequestInit) => Promise<Response>;
  clients?: Array<{ url: string; navigated: string[]; navigate(url: string): Promise<void> }>;
}) {
  const origin = deps.origin ?? "https://comma.example.test:8447";
  const store = deps.caches ?? new Map<string, Map<string, Response>>();
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  let skipWaitingCalls = 0;
  let unregistered = 0;
  const order: string[] = [];
  const matchAllArgs: unknown[] = [];

  const cachesApi = {
    async open(name: string): Promise<FakeCache> {
      if (deps.failOpen) throw new Error("QuotaExceededError");
      let bucket = store.get(name);
      if (!bucket) {
        bucket = new Map();
        store.set(name, bucket);
      }
      return {
        entries: bucket,
        async put(key: string, value: Response) {
          if (deps.failPutAt?.(key)) throw new Error("QuotaExceededError");
          bucket.set(key, value);
        },
        async match(key: string) {
          return bucket.get(key);
        },
      };
    },
    async keys() {
      if (deps.failKeys) throw new Error("CacheStorage unavailable");
      return [...store.keys()];
    },
    async delete(name: string) {
      return store.delete(name);
    },
  };

  const selfObj = {
    location: { origin },
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    skipWaiting() {
      skipWaitingCalls += 1;
      return Promise.resolve();
    },
    registration: {
      unregister() {
        order.push("unregister");
        unregistered += 1;
        return Promise.resolve(true);
      },
    },
    clients: {
      matchAll: async (options?: unknown) => {
        order.push("matchAll");
        matchAllArgs.push(options);
        // Simulate WebKit returning no clients if matchAll runs after unregister().
        return unregistered > 0 ? [] : (deps.clients ?? []);
      },
    },
  };

  new Function("self", "caches", "fetch", "Request", "URL", source)(
    selfObj,
    cachesApi,
    deps.fetcher,
    Request,
    URL,
  );

  async function dispatchLifecycle(type: "install" | "activate"): Promise<void> {
    const waits: Promise<unknown>[] = [];
    for (const fn of listeners.get(type) ?? []) {
      fn({ waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
    }
    await Promise.all(waits);
  }

  function dispatchMessage(data: unknown): void {
    for (const fn of listeners.get("message") ?? []) {
      fn({ data });
    }
  }

  async function dispatchFetch(url: string, init?: { method?: string; mode?: string }): Promise<Response | undefined> {
    let responsePromise: Promise<Response> | undefined;
    const request = {
      url,
      method: init?.method ?? "GET",
      mode: init?.mode ?? "cors",
    };
    for (const fn of listeners.get("fetch") ?? []) {
      fn({
        request,
        respondWith: (p: Promise<Response>) => { responsePromise = p; },
      });
    }
    return responsePromise ? await responsePromise : undefined;
  }

  return {
    store,
    order,
    matchAllArgs,
    get skipWaitingCalls() { return skipWaitingCalls; },
    get unregistered() { return unregistered; },
    dispatchLifecycle,
    dispatchMessage,
    dispatchFetch,
  };
}

describe("collectPrecacheUrls", () => {
  test("collects index, static chunks, fonts, and icons while excluding compressed siblings and /api", () => {
    const root = mkdtempSync(join(tmpdir(), "comma-sw-collect-"));
    roots.push(root);
    mkdirSync(join(root, "_expo/static/js/web"), { recursive: true });
    mkdirSync(join(root, "_expo/static/css"), { recursive: true });
    mkdirSync(join(root, "assets/fonts"), { recursive: true });
    mkdirSync(join(root, "api"), { recursive: true });

    writeFileSync(join(root, "index.html"), "<html></html>");
    writeFileSync(join(root, "index.html.br"), "compressed");
    writeFileSync(join(root, "manifest.webmanifest"), "{}");
    writeFileSync(join(root, "favicon.png"), "png");
    writeFileSync(join(root, "sw.js"), "// sw");
    writeFileSync(join(root, "_expo/static/js/web/entry-111.js"), "entry");
    writeFileSync(join(root, "_expo/static/js/web/entry-111.js.br"), "br");
    writeFileSync(join(root, "_expo/static/js/web/__common-222.js"), "common");
    writeFileSync(join(root, "_expo/static/js/web/search-333.js"), "lazy");
    writeFileSync(join(root, "_expo/static/js/web/search-333.js.map"), "map");
    writeFileSync(join(root, "_expo/static/css/app-444.css"), "css");
    writeFileSync(join(root, "assets/fonts/Ionicons.abcdef0123456789abcdef0123456789.ttf"), "ttf");
    writeFileSync(join(root, "api/convex-token"), "secret");

    expect(collectPrecacheUrls(root)).toEqual([
      "/_expo/static/css/app-444.css",
      "/_expo/static/js/web/__common-222.js",
      "/_expo/static/js/web/entry-111.js",
      "/_expo/static/js/web/search-333.js",
      "/assets/fonts/Ionicons.abcdef0123456789abcdef0123456789.ttf",
      "/favicon.png",
      "/index.html",
      "/manifest.webmanifest",
    ]);
  });
});

describe("renderServiceWorker", () => {
  const URLS = ["/index.html", "/_expo/static/js/web/entry-v1.js", "/_expo/static/js/web/search-v1.js"];
  const assetResponse = (version: string, path: string, body = `body:${path}`) => (
    path === "/index.html"
      ? new Response(`<meta name="comma-web-sha" content="${version}"/>${body}`, {
          status: 200, headers: { "content-type": "text/html; charset=utf-8" },
        })
      : new Response(body, { status: 200, headers: { "content-type": "application/javascript" } })
  );

  test("installs one complete version without skipWaiting, never caches /api, and activates only on Reload message", async () => {
    const version = "1".repeat(40);
    const source = renderServiceWorker(version, URLS);
    const networkCalls: string[] = [];
    const env = runWorkerScript(source, {
      fetcher: async (input) => {
        const url = typeof input === "string" ? input : input.url;
        const path = url.startsWith("http") ? new URL(url).pathname : url;
        networkCalls.push(path);
        return assetResponse(version, path);
      },
    });

    await env.dispatchLifecycle("install");
    expect(env.skipWaitingCalls).toBe(0);
    expect([...env.store.keys()]).toEqual([`${SW_CACHE_PREFIX}${version}`]);
    expect([...(env.store.get(`${SW_CACHE_PREFIX}${version}`)?.keys() ?? [])].sort()).toEqual([...URLS].sort());

    networkCalls.length = 0;
    // Navigation and listed assets are served from cache without touching the network.
    const nav = await env.dispatchFetch("https://comma.example.test:8447/settings", { mode: "navigate" });
    expect(await nav?.text()).toContain("body:/index.html");
    const chunk = await env.dispatchFetch("https://comma.example.test:8447/_expo/static/js/web/search-v1.js");
    expect(await chunk?.text()).toBe("body:/_expo/static/js/web/search-v1.js");
    expect(networkCalls).toEqual([]);

    // /api/*, cross-origin, POST, and unlisted private URLs are never intercepted.
    expect(await env.dispatchFetch("https://comma.example.test:8447/api/convex-token")).toBeUndefined();
    expect(await env.dispatchFetch("https://comma.example.test:8447/api/deploy/status")).toBeUndefined();
    expect(await env.dispatchFetch("https://example.convex.cloud/api/storage/photo-1")).toBeUndefined();
    expect(await env.dispatchFetch("https://comma.example.test:8447/private/photo.jpg")).toBeUndefined();
    expect(await env.dispatchFetch("https://comma.example.test:8447/index.html", { method: "POST" })).toBeUndefined();

    // Only the explicit Reload message calls skipWaiting.
    env.dispatchMessage({ type: SW_ACTIVATE_MESSAGE });
    expect(env.skipWaitingCalls).toBe(1);
  });

  test("aborts install and deletes the partial cache if any file fails or storage quota throws", async () => {
    const version = "2".repeat(40);
    const source = renderServiceWorker(version, URLS);
    const env = runWorkerScript(source, {
      failPutAt: (url) => url.includes("search-v1"),
      fetcher: async (input) => {
        const url = typeof input === "string" ? input : input.url;
        return assetResponse(version, new URL(url, "https://comma.example.test:8447").pathname, "ok");
      },
    });

    await expect(env.dispatchLifecycle("install")).rejects.toThrow("QuotaExceededError");
    expect(env.store.size).toBe(0);
  });

  test("aborts install when a JS chunk returns SPA fallback HTML, index.html has a mismatched SHA, or a response was redirected", async () => {
    const version = "4".repeat(40);
    const source = renderServiceWorker(version, URLS);

    // 1. Deleted chunk served as 200 OK text/html fallback during deploy swap.
    const htmlChunkEnv = runWorkerScript(source, {
      fetcher: async (input) => {
        const path = new URL(typeof input === "string" ? input : input.url, "https://comma.example.test:8447").pathname;
        if (path.endsWith(".js")) return new Response("<html>fallback</html>", { status: 200, headers: { "content-type": "text/html" } });
        return assetResponse(version, path);
      },
    });
    await expect(htmlChunkEnv.dispatchLifecycle("install")).rejects.toThrow("returned html");
    expect(htmlChunkEnv.store.size).toBe(0);

    // 2. index.html came from a newer deploy SHA than sw.js.
    const wrongShaEnv = runWorkerScript(source, {
      fetcher: async (input) => {
        const path = new URL(typeof input === "string" ? input : input.url, "https://comma.example.test:8447").pathname;
        return assetResponse(path === "/index.html" ? "5".repeat(40) : version, path);
      },
    });
    await expect(wrongShaEnv.dispatchLifecycle("install")).rejects.toThrow("version mismatch");
    expect(wrongShaEnv.store.size).toBe(0);

    // 3. Redirected /index.html response must not be cached for navigate mode.
    const redirectedEnv = runWorkerScript(source, {
      fetcher: async (input) => {
        const path = new URL(typeof input === "string" ? input : input.url, "https://comma.example.test:8447").pathname;
        const response = assetResponse(version, path);
        if (path === "/index.html") Object.defineProperty(response, "redirected", { value: true });
        return response;
      },
    });
    await expect(redirectedEnv.dispatchLifecycle("install")).rejects.toThrow("precache /index.html");
    expect(redirectedEnv.store.size).toBe(0);
  });

  test("falls back to network when cache was evicted or storage throws, and honors one-shot network-first Reload", async () => {
    const version = "3".repeat(40);
    const source = renderServiceWorker(version, URLS);
    const env = runWorkerScript(source, {
      fetcher: async (input) => {
        const url = typeof input === "string" ? input : input.url;
        const path = new URL(url, "https://comma.example.test:8447").pathname;
        return assetResponse(version, path, `net:${path}`);
      },
    });
    await env.dispatchLifecycle("install");

    // One-shot network-first navigation asks the Mini first on Reload.
    env.dispatchMessage({ type: SW_NETWORK_NEXT_NAV_MESSAGE });
    const freshNav = await env.dispatchFetch("https://comma.example.test:8447/", { mode: "navigate" });
    expect(await freshNav?.text()).toBe("net:/");

    // Evict cached index.html -> falls back to network.
    env.store.get(`${SW_CACHE_PREFIX}${version}`)?.delete("/index.html");
    const evictedNav = await env.dispatchFetch("https://comma.example.test:8447/", { mode: "navigate" });
    expect(await evictedNav?.text()).toBe("net:/");
  });

  test("activate removes older comma-shell-* caches while keeping unrelated caches", async () => {
    const caches = new Map<string, Map<string, Response>>([
      [`${SW_CACHE_PREFIX}${"1".repeat(40)}`, new Map()],
      [`${SW_CACHE_PREFIX}${"2".repeat(40)}`, new Map()],
      ["unrelated-cache", new Map()],
    ]);
    const source = renderServiceWorker("2".repeat(40), URLS);
    const env = runWorkerScript(source, { caches, fetcher: async () => new Response("ok") });
    await env.dispatchLifecycle("activate");
    expect([...env.store.keys()].sort()).toEqual([`${SW_CACHE_PREFIX}${"2".repeat(40)}`, "unrelated-cache"]);
  });
});

describe("self-removing replacement worker", () => {
  test("checked-in scripts/sw-uninstall.js matches generator and clears caches, unregisters, and reloads clients", async () => {
    const generated = renderUninstallServiceWorker();
    const checkedIn = readFileSync(join(import.meta.dir, "../../scripts/sw-uninstall.js"), "utf8");
    expect(checkedIn).toBe(generated);

    const caches = new Map<string, Map<string, Response>>([
      [`${SW_CACHE_PREFIX}${"1".repeat(40)}`, new Map()],
      [`${SW_CACHE_PREFIX}${"2".repeat(40)}`, new Map()],
      ["keep-other", new Map()],
    ]);
    const client = {
      url: "https://comma.example.test:8447/",
      navigated: [] as string[],
      async navigate(url: string) { this.navigated.push(url); },
    };
    const env = runWorkerScript(checkedIn, {
      caches,
      clients: [client],
      fetcher: async () => new Response("ok"),
    });

    await env.dispatchLifecycle("install");
    expect(env.skipWaitingCalls).toBe(1);
    await env.dispatchLifecycle("activate");
    expect([...env.store.keys()]).toEqual(["keep-other"]);
    expect(env.order).toEqual(["matchAll", "unregister"]);
    expect(env.matchAllArgs).toEqual([{ type: "window", includeUncontrolled: true }]);
    expect(env.unregistered).toBe(1);
    expect(client.navigated).toEqual(["https://comma.example.test:8447/"]);
  });

  test("uninstall worker still unregisters and reloads clients when CacheStorage.keys throws", async () => {
    const client = {
      url: "https://comma.example.test:8447/",
      navigated: [] as string[],
      async navigate(url: string) { this.navigated.push(url); },
    };
    const env = runWorkerScript(renderUninstallServiceWorker(), {
      failKeys: true,
      clients: [client],
      fetcher: async () => new Response("ok"),
    });
    await env.dispatchLifecycle("activate");
    expect(env.order).toEqual(["matchAll", "unregister"]);
    expect(env.unregistered).toBe(1);
    expect(client.navigated).toEqual(["https://comma.example.test:8447/"]);
  });

  test("publish-sw-uninstall.sh replaces sw.js and refreshes .br and .gz siblings", async () => {
    const { brotliDecompressSync, gunzipSync } = await import("node:zlib");
    const root = mkdtempSync(join(tmpdir(), "comma-sw-uninstall-"));
    roots.push(root);
    writeFileSync(join(root, "sw.js"), "// old worker");
    writeFileSync(join(root, "sw.js.br"), "stale-br");
    writeFileSync(join(root, "sw.js.gz"), "stale-gz");

    const script = join(import.meta.dir, "../../scripts/publish-sw-uninstall.sh");
    const proc = Bun.spawnSync({ cmd: ["/bin/bash", script, root], stdout: "pipe", stderr: "pipe" });
    expect(proc.exitCode, proc.stderr.toString()).toBe(0);

    const plain = readFileSync(join(root, "sw.js"), "utf8");
    expect(plain).toContain("registration.unregister()");
    expect(brotliDecompressSync(readFileSync(join(root, "sw.js.br"))).toString("utf8")).toBe(plain);
    expect(gunzipSync(readFileSync(join(root, "sw.js.gz"))).toString("utf8")).toBe(plain);
  });
});
