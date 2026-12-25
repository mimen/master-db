import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "../fixtures/desk";

test.use({ serviceWorkers: "allow" });

const IMSG_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const FIXTURE_DIST = join(IMSG_ROOT, "e2e/fixture/dist");
const SHA_V1 = "1111111111111111111111111111111111111111";
const SHA_V2 = "2222222222222222222222222222222222222222";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".wav": "audio/wav",
};

function buildProductionCopy(sha: string, extraAssets?: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), `comma-sw-e2e-${sha.slice(0, 6)}-`));
  cpSync(FIXTURE_DIST, dir, { recursive: true });
  // Strip any existing release SHA meta or SW registration so post-export stamps this exact version.
  const indexPath = join(dir, "index.html");
  let html = readFileSync(indexPath, "utf8");
  html = html.replace(/<meta name="comma-web-sha"[^>]*\/>/g, "");
  writeFileSync(indexPath, html);
  for (const [rel, body] of Object.entries(extraAssets ?? {})) {
    writeFileSync(join(dir, rel), body);
  }
  execFileSync("bun", ["--no-env-file", "client/scripts/post-export.ts", dir], {
    cwd: IMSG_ROOT,
    env: {
      ...process.env,
      EXPO_PUBLIC_CONVEX_URL: "",
      EXPO_PUBLIC_IMSG_RELEASE_ENVIRONMENT: "production",
      EXPO_PUBLIC_IMSG_WEB_SHA: sha,
    },
    stdio: "pipe",
  });
  return dir;
}

interface TestOrigin {
  readonly origin: string;
  setDist(dir: string, deployedSha: string): void;
  close(): Promise<void>;
}

async function startOrigin(initialDist: string, initialSha: string, fixtureOrigin: string): Promise<TestOrigin> {
  let distDir = initialDist;
  let deployedSha = initialSha;

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;

    if (pathname === "/api/deploy/status") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ environment: "production", branch: null, webSha: deployedSha }));
      return;
    }

    if (pathname.startsWith("/api/") || pathname.startsWith("/__fixture/")) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const upstream = await fetch(`${fixtureOrigin}${pathname}${reqUrl.search}`, {
        method: req.method,
        headers: req.headers["content-type"] ? { "content-type": String(req.headers["content-type"]) } : undefined,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks),
      });
      const body = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(upstream.status, {
        "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
        "cache-control": "no-store",
      });
      res.end(body);
      return;
    }

    const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const candidate = join(distDir, relativePath);
    const hasExact = relativePath !== "" && !relativePath.includes("..") && readSafe(candidate) !== null;
    const filePath = hasExact ? candidate : join(distDir, "index.html");
    const data = readSafe(filePath);
    if (!data) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const noStore = pathname === "/" || pathname === "/index.html" || pathname === "/sw.js" || !hasExact;
    res.writeHead(200, {
      "content-type": MIME[extname(filePath)] ?? "application/octet-stream",
      "cache-control": noStore ? "no-store" : "public, max-age=31536000, immutable",
    });
    res.end(data);
  };

  const server: Server = createServer((req, res) => {
    void handler(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server failed to bind");
  const origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    setDist(nextDist: string, nextSha: string) {
      distDir = nextDist;
      deployedSha = nextSha;
    },
    close: () => new Promise<void>((resolveClose) => {
      server.closeAllConnections();
      server.close(() => resolveClose());
    }),
  };
}

function readSafe(filePath: string): Buffer | null {
  try {
    return readFileSync(filePath);
  } catch {
    return null;
  }
}

test.beforeEach(async ({ fixtureOrigin }) => {
  // These specs use fixtureOrigin directly (without the { desk } fixture), so reset worker state explicitly.
  const reset = await fetch(`${fixtureOrigin}/__fixture/reset`, { method: "POST" });
  expect(reset.ok, `fixture reset failed (${reset.status})`).toBe(true);
});

test("cold offline launch opens Comma with its saved list and every screen never visited online", async ({ browser, fixtureOrigin }) => {
  const distV1 = buildProductionCopy(SHA_V1);
  const server = await startOrigin(distV1, SHA_V1, fixtureOrigin);
  const context = await browser.newContext({ serviceWorkers: "allow", viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    const target = window as Window & {
      __TAURI__?: {
        core: { invoke: (command: string) => Promise<unknown> };
        event: { listen: () => Promise<() => void> };
        window: { getCurrentWindow: () => { close: () => Promise<void> } };
      };
    };
    target.__TAURI__ = {
      core: {
        invoke: async (command: string): Promise<unknown> => {
          if (command === "message_copy_key") return "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
          throw new Error(`Command ${command} not found`);
        },
      },
      event: { listen: async () => () => undefined },
      window: { getCurrentWindow: () => ({ close: async () => undefined }) },
    };
  });

  try {
    // Online visit: ONLY open the home screen; never open Search, ⌘K, Mail, Contacts, Settings, or Details.
    const onlinePage = await context.newPage();
    await onlinePage.goto(`${server.origin}/`, { waitUntil: "load" });
    await expect(onlinePage.getByTestId("conversation-row").filter({ hasText: "Alex Rivera" }).first()).toBeVisible();

    // Wait for the service worker to finish precaching the entire build and for the sealed snapshot to persist.
    await expect.poll(async () => onlinePage.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      if (!reg.active) return false;
      if (localStorage.getItem("imsg.chatSnapshot.v1") !== null) return false;
      return await new Promise<boolean>((resolve) => {
        const req = indexedDB.open("comma-copy", 1);
        req.onerror = () => resolve(false);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("secrets")) { db.close(); resolve(false); return; }
          const getReq = db.transaction("secrets").objectStore("secrets").get("imsg.chatSnapshot.v1");
          getReq.onerror = () => { db.close(); resolve(false); };
          getReq.onsuccess = () => { const ok = getReq.result instanceof Uint8Array; db.close(); resolve(ok); };
        };
      });
    }), { timeout: 15_000 }).toBe(true);

    // Verify zero /api/* entries exist in any cache bucket.
    const cachedApiUrls = await onlinePage.evaluate(async () => {
      const names = await caches.keys();
      const apiUrls: string[] = [];
      for (const name of names) {
        const cache = await caches.open(name);
        for (const req of await cache.keys()) {
          if (new URL(req.url).pathname.startsWith("/api")) apiUrls.push(req.url);
        }
      }
      return apiUrls;
    });
    expect(cachedApiUrls).toEqual([]);

    // Quit the app and make the Mini + network completely unreachable.
    await onlinePage.close();
    await server.close();
    await context.setOffline(true);

    // Cold launch while completely offline.
    const offlinePage = await context.newPage();
    await offlinePage.goto(`${server.origin}/`, { waitUntil: "domcontentloaded" });

    // Saved conversation list renders from device.
    const alexRow = offlinePage.getByTestId("conversation-row").filter({ hasText: "Alex Rivera" }).first();
    await expect(alexRow).toBeVisible({ timeout: 15_000 });

    // 1. Details (never visited online).
    await alexRow.click();
    await offlinePage.getByRole("button", { name: "Conversation info" }).click();
    await expect(offlinePage.getByText("Details", { exact: true }).first()).toBeVisible();

    // 2. ⌘K Command Palette (never visited online).
    await offlinePage.keyboard.press("Meta+k");
    await expect(offlinePage.getByRole("combobox", { name: "Search or jump to" })).toBeVisible();
    await offlinePage.keyboard.press("Escape");

    // 3. Search screen (never visited online).
    await offlinePage.goto(`${server.origin}/search`, { waitUntil: "domcontentloaded" });
    await expect(offlinePage.getByRole("textbox", { name: "Search contacts and messages…" })).toBeVisible();

    // 4. Mail workspace (never visited online).
    await offlinePage.goto(`${server.origin}/`, { waitUntil: "domcontentloaded" });
    await expect(offlinePage.getByTestId("conversation-row").first()).toBeVisible();
    await offlinePage.getByRole("button", { name: "Mail", exact: true }).click();
    await expect(offlinePage.getByRole("textbox", { name: "Search mail" })).toBeVisible();

    // 5. Contacts workspace (never visited online).
    await offlinePage.getByRole("button", { name: "Contacts", exact: true }).click();
    await expect(offlinePage.getByRole("textbox", { name: "Search contacts" })).toBeVisible();

    // 6. Settings (never visited online).
    await offlinePage.getByRole("button", { name: "Settings" }).first().click();
    await expect(offlinePage.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  } finally {
    await context.close();
    await server.close().catch(() => undefined);
    rmSync(distV1, { recursive: true, force: true });
  }
});

test("old saved page keeps working until Reload, then switches completely to the new version", async ({ browser, fixtureOrigin }) => {
  const distV1 = buildProductionCopy(SHA_V1, {
    "_expo/static/js/web/version-marker-v1.js": "window.__MARKER = 'v1';",
  });
  const distV2 = buildProductionCopy(SHA_V2, {
    "_expo/static/js/web/version-marker-v2.js": "window.__MARKER = 'v2';",
  });
  const server = await startOrigin(distV1, SHA_V1, fixtureOrigin);
  const context = await browser.newContext({ serviceWorkers: "allow", viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    const target = window as Window & {
      __TAURI__?: {
        core: { invoke: (command: string) => Promise<unknown> };
        event: { listen: () => Promise<() => void> };
        window: { getCurrentWindow: () => { close: () => Promise<void> } };
      };
    };
    target.__TAURI__ = {
      core: {
        invoke: async (command: string): Promise<unknown> => {
          if (command === "message_copy_key") return "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
          throw new Error(`Command ${command} not found`);
        },
      },
      event: { listen: async () => () => undefined },
      window: { getCurrentWindow: () => ({ close: async () => undefined }) },
    };
  });

  try {
    // Tell the client its running release identity matches the served HTML meta tag (read lazily after <head> parses).
    await context.addInitScript(() => {
      Object.defineProperty(globalThis, "__IMSG_RELEASE_BUILD__", {
        configurable: true,
        get() {
          const sha = document.querySelector('meta[name="comma-web-sha"]')?.getAttribute("content") ?? null;
          return { environment: "production", branch: null, webSha: sha };
        },
      });
    });

    const page = await context.newPage();
    await page.goto(`${server.origin}/`, { waitUntil: "load" });
    await expect(page.getByTestId("conversation-row").first()).toBeVisible();
    await expect.poll(async () => page.evaluate(async () => Boolean((await navigator.serviceWorker.ready).active))).toBe(true);

    // Reload once so SW v1 controls this page.
    await page.reload({ waitUntil: "load" });
    await expect.poll(async () => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    expect(await page.locator('meta[name="comma-web-sha"]').getAttribute("content")).toBe(SHA_V1);

    // Server deploys v2 (and drops v1's marker file from disk).
    server.setDist(distV2, SHA_V2);

    // Trigger visibility change so installWebReleaseMonitor checks /api/deploy/status immediately.
    await page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    // Reload banner appears while v1 stays in control and v2 downloads into waiting state.
    const reloadButton = page.getByRole("button", { name: "Reload web update" });
    await expect(reloadButton).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      return Boolean(reg?.waiting);
    }), { timeout: 15_000 }).toBe(true);

    // Old page still runs v1 and still serves v1's asset from comma-shell-v1 without mixing v2.
    expect(await page.locator('meta[name="comma-web-sha"]').getAttribute("content")).toBe(SHA_V1);
    const v1MarkerStatus = await page.evaluate(async () => (await fetch("/_expo/static/js/web/version-marker-v1.js")).text());
    expect(v1MarkerStatus).toBe("window.__MARKER = 'v1';");

    // Click Reload -> SW v2 activates, page reloads cleanly into v2, and comma-shell-v1 is removed.
    await Promise.all([
      page.waitForNavigation({ waitUntil: "load" }),
      reloadButton.click(),
    ]);
    await expect(page.getByTestId("conversation-row").first()).toBeVisible();
    expect(await page.locator('meta[name="comma-web-sha"]').getAttribute("content")).toBe(SHA_V2);
    await expect(page.getByRole("button", { name: "Reload web update" })).toHaveCount(0);

    const cacheKeys = await page.evaluate(async () => caches.keys());
    expect(cacheKeys).toEqual([`comma-shell-${SHA_V2}`]);
    const v2Marker = await page.evaluate(async () => (await fetch("/_expo/static/js/web/version-marker-v2.js")).text());
    expect(v2Marker).toBe("window.__MARKER = 'v2';");
  } finally {
    await context.close();
    await server.close().catch(() => undefined);
    rmSync(distV1, { recursive: true, force: true });
    rmSync(distV2, { recursive: true, force: true });
  }
});

test("self-removing replacement worker clears cached shells, unregisters itself, and returns to network", async ({ browser, fixtureOrigin }) => {
  const distV1 = buildProductionCopy(SHA_V1);
  const server = await startOrigin(distV1, SHA_V1, fixtureOrigin);
  const context = await browser.newContext({ serviceWorkers: "allow", viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    const target = window as Window & {
      __TAURI__?: {
        core: { invoke: (command: string) => Promise<unknown> };
        event: { listen: () => Promise<() => void> };
        window: { getCurrentWindow: () => { close: () => Promise<void> } };
      };
    };
    target.__TAURI__ = {
      core: {
        invoke: async (command: string): Promise<unknown> => {
          if (command === "message_copy_key") return "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
          throw new Error(`Command ${command} not found`);
        },
      },
      event: { listen: async () => () => undefined },
      window: { getCurrentWindow: () => ({ close: async () => undefined }) },
    };
  });

  try {
    const page = await context.newPage();
    await page.goto(`${server.origin}/`, { waitUntil: "load" });
    await expect(page.getByTestId("conversation-row").first()).toBeVisible();
    await expect.poll(async () => page.evaluate(async () => Boolean((await navigator.serviceWorker.ready).active))).toBe(true);
    await page.reload({ waitUntil: "load" });
    await expect.poll(async () => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);

    // Publish the kill-switch replacement worker using the checked-in recovery script.
    execFileSync("/bin/bash", [join(IMSG_ROOT, "scripts/publish-sw-uninstall.sh"), distV1], { stdio: "pipe" });

    // Trigger SW update check (or next navigation) -> kill switch skips waiting, clears caches, and unregisters itself.
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg?.update();
    });

    // The replacement reloads the page once it is done, so a check caught by that reload is asked again.
    await expect(async () => {
      expect(await page.evaluate(async () => {
        const regs = await navigator.serviceWorker.getRegistrations();
        const keys = (await caches.keys()).filter((k) => k.startsWith("comma-shell-"));
        return { regs: regs.length, keys: keys.length };
      })).toEqual({ regs: 0, keys: 0 });
    }).toPass({ timeout: 15_000 });
  } finally {
    await context.close();
    await server.close().catch(() => undefined);
    rmSync(distV1, { recursive: true, force: true });
  }
});
