import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Hono } from "hono";
import { precompressedStatic } from "../../server/compression";
import { isAllowedTokenRequest } from "../../server/convex-token";

export interface PreviewServerOptions {
  readonly staticRoot: string;
  readonly upstreamUrl: string;
  readonly manifestPath: string;
}

export function createPreviewFetch(options: PreviewServerOptions): (request: Request) => Promise<Response> {
  const root = resolve(options.staticRoot);
  const recordActivity = createActivityRecorder(options.manifestPath);
  const statics = new Hono();
  statics.use("/*", precompressedStatic(root));
  statics.get("*", precompressedStatic(root, true));
  return async (request: Request): Promise<Response> => {
    await recordActivity();
    const url = new URL(request.url);
    if (url.pathname === "/__comma/manifest") {
      return new Response(Bun.file(options.manifestPath), {
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
    if (url.pathname === "/api/deploy/status" && (request.method === "GET" || request.method === "HEAD")) {
      return branchDeployStatus(options.manifestPath);
    }
    const pathname = url.pathname;
    const retained = ["/api/health", "/api/convex-token", "/api/desktop-release", "/api/desktop-version"].includes(pathname)
      || /^\/api\/desktop-release\/artifact\/[^/]+$/.test(pathname);
    if ((request.method === "GET" || request.method === "HEAD") && retained) {
      if (
        pathname === "/api/convex-token"
        && !isAllowedTokenRequest(
          request.headers.get("host") ?? undefined,
          request.url,
          request.headers.get("sec-fetch-site") ?? undefined,
        )
      ) {
        return Response.json({ error: "Forbidden" }, { status: 403, headers: { "cache-control": "no-store" } });
      }
      const upstream = new URL(`${url.pathname}${url.search}`, options.upstreamUrl);
      const headers = new Headers(request.headers);
      headers.delete("host");
      headers.set("x-comma-preview", "production-proxy");
      return fetch(upstream, {
        method: request.method,
        headers,
        body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
        redirect: "manual",
        signal: request.signal,
        // Bun would gunzip the body yet keep Content-Encoding; relay the upstream bytes as sent.
        decompress: false,
      });
    }

    if (pathname === "/api" || pathname.startsWith("/api/")) return Response.json({ error: "Not found" }, { status: 404 });
    return statics.fetch(request);
  };
}

export async function branchDeployStatus(manifestPath: string): Promise<Response> {
  try {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      branch?: string;
      sourceSha?: string;
    };
    if (!manifest.branch?.trim() || !/^[a-f0-9]{40}$/i.test(manifest.sourceSha ?? "")) {
      return Response.json({ error: "branch release unavailable" }, { status: 503 });
    }
    return Response.json({
      environment: "preview",
      branch: manifest.branch,
      webSha: manifest.sourceSha?.toLowerCase(),
    }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "branch release unavailable" }, { status: 503 });
  }
}

export function createActivityRecorder(
  manifestPath: string,
  now: () => number = Date.now,
  intervalMs = 60_000,
): () => Promise<void> {
  let lastRecordedAt = 0;
  return async (): Promise<void> => {
    const timestamp = now();
    if (timestamp - lastRecordedAt < intervalMs) return;
    try {
      const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { lastActivityAt?: string };
      manifest.lastActivityAt = new Date(timestamp).toISOString();
      const temporary = `${manifestPath}.${process.pid}.tmp`;
      await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`);
      await rename(temporary, manifestPath);
      lastRecordedAt = timestamp;
    } catch (error) {
      console.error(`Could not record branch preview activity: ${String(error)}`);
    }
  };
}

if (import.meta.main) {
  const port = Number(Bun.env.PORT);
  const hostname = Bun.env.HOST ?? "127.0.0.1";
  const staticRoot = Bun.env.STATIC_ROOT;
  const upstreamUrl = Bun.env.UPSTREAM_URL;
  const manifestPath = Bun.env.MANIFEST_PATH;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("PORT must be a valid TCP port");
  if (!staticRoot) throw new Error("STATIC_ROOT is required");
  if (!upstreamUrl) throw new Error("UPSTREAM_URL is required");
  if (!manifestPath) throw new Error("MANIFEST_PATH is required");
  if (!["127.0.0.1", "::1", "localhost"].includes(hostname)) {
    throw new Error("Branch previews must bind to loopback; Tailscale Serve owns tailnet exposure");
  }
  console.log(`Comma UI preview proxy on ${hostname}:${port} -> ${upstreamUrl}`);
  Bun.serve({
    hostname,
    port,
    idleTimeout: 120,
    fetch: createPreviewFetch({ staticRoot, upstreamUrl, manifestPath }),
  });
}
