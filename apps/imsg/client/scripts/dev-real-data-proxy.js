const http = require("node:http");
const https = require("node:https");

function parseOriginFormUrl(url) {
  const raw = url ?? "/";
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
    return null;
  }
  try {
    const parsed = new URL(raw, "http://localhost");
    return parsed.origin === "http://localhost" ? parsed : null;
  } catch {
    return null;
  }
}

function shouldProxy(url) {
  const parsed = parseOriginFormUrl(url);
  if (!parsed) return false;
  const pathname = parsed.pathname;
  return ["/api/health", "/api/convex-token", "/api/deploy/status", "/api/desktop-release", "/api/desktop-version"].includes(pathname)
    || /^\/api\/desktop-release\/artifact\/[^/]+$/.test(pathname);
}

function proxyRequest(request, response, upstreamUrl, parsedRequestUrl) {
  const target = new URL(`${parsedRequestUrl.pathname}${parsedRequestUrl.search}`, upstreamUrl.origin);
  if (target.origin !== upstreamUrl.origin) {
    response.writeHead(400, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify({ error: "Bad request" }));
    return;
  }
  const transport = target.protocol === "https:" ? https : http;
  const headers = { ...request.headers, host: target.host, "x-comma-preview": "production-proxy" };
  const upstream = transport.request(target, {
    method: request.method,
    headers,
  }, (upstreamResponse) => {
    const destroyDownstream = (error) => {
      if (!response.writableEnded) response.destroy(error);
    };
    upstreamResponse.on("aborted", () => destroyDownstream(new Error("Upstream response aborted")));
    upstreamResponse.on("error", destroyDownstream);
    response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
    upstreamResponse.pipe(response);
  });

  upstream.on("error", (error) => {
    if (response.headersSent) {
      response.destroy(error);
      return;
    }
    response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify({ error: `Development proxy failed: ${error.message}` }));
  });
  request.on("aborted", () => upstream.destroy());
  response.on("close", () => {
    if (!response.writableEnded) upstream.destroy();
  });
  request.pipe(upstream);
}

function createDevRealDataMiddleware(next, upstreamUrl) {
  const parsed = new URL(upstreamUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("IMSG_DEV_UPSTREAM_URL must be an absolute HTTP(S) URL");
  }
  return (request, response, nextCallback) => {
    const parsedRequestUrl = parseOriginFormUrl(request.url);
    if (!parsedRequestUrl) {
      response.writeHead(400, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: "Bad request" }));
      return;
    }
    if ((request.method === "GET" || request.method === "HEAD") && shouldProxy(request.url)) {
      proxyRequest(request, response, parsed, parsedRequestUrl);
      return;
    }
    const pathname = parsedRequestUrl.pathname;
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      response.writeHead(404, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: "Not found" }));
      return;
    }
    next(request, response, nextCallback);
  };
}

module.exports = { createDevRealDataMiddleware, shouldProxy };
