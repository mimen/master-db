import { describe, expect, test } from "bun:test";
import { Hono } from "hono";

import { CONVEX_TOKEN_HEADERS } from "../shared/convex-token-request";
import { registerConvexTokenRoute, type ConvexAuthClient } from "./convex-token";

const HOUR = 60 * 60 * 1000;

function jwt(expiresAtMs: number, label: string): string {
  const payload = Buffer.from(JSON.stringify({ exp: expiresAtMs / 1000, label })).toString("base64url");
  return `header.${payload}.signature`;
}

type Call = { provider?: string; secret?: unknown; refreshToken?: string };

function harness(options: {
  respond: (call: Call, clock: number) => Promise<{ tokens: { token: string; refreshToken: string } | null }>;
  config?: { convexCloudUrl: string | null; commaBridgeSecret: string | null };
}) {
  let clock = 1_000 * HOUR;
  const calls: Call[] = [];
  const client: ConvexAuthClient = {
    action: async (_reference, args) => {
      const call: Call = "refreshToken" in args
        ? { refreshToken: args.refreshToken }
        : { provider: args.provider, secret: args.params.secret };
      calls.push(call);
      return options.respond(call, clock);
    },
  };
  const app = new Hono();
  registerConvexTokenRoute(
    app,
    options.config ?? { convexCloudUrl: "https://example.convex.cloud", commaBridgeSecret: "s3cret" },
    { client, now: () => clock },
  );
  return {
    calls,
    advance: (ms: number) => { clock += ms; },
    fetch: app.fetch,
    get: async (path = "/api/convex-token", headers: Record<string, string> = CONVEX_TOKEN_HEADERS) => {
      const response = await app.request(path, { headers });
      return { status: response.status, body: await response.json() as { token?: string; error?: string } };
    },
  };
}

describe("GET /api/convex-token", () => {
  test("signs in with the tailnet secret once and reuses the cached token", async () => {
    const h = harness({ respond: async (_call, now) => ({ tokens: { token: jwt(now + HOUR, "a"), refreshToken: "r1" } }) });
    const first = await h.get();
    const second = await h.get();
    expect(first).toEqual({ status: 200, body: { token: jwt(1_001 * HOUR, "a") } });
    expect(second.body.token).toBe(first.body.token);
    expect(h.calls).toEqual([{ provider: "tailnet", secret: "s3cret" }]);
  });

  test("refreshes within ten minutes of expiry and on ?refresh=1", async () => {
    let n = 0;
    const h = harness({ respond: async (_call, now) => ({ tokens: { token: jwt(now + HOUR, `t${++n}`), refreshToken: `r${n}` } }) });
    await h.get();
    h.advance(HOUR - 9 * 60 * 1000);
    await h.get();
    await h.get("/api/convex-token?refresh=1");
    expect(h.calls).toEqual([
      { provider: "tailnet", secret: "s3cret" },
      { refreshToken: "r1" },
      { refreshToken: "r2" },
    ]);
  });

  test("falls back to the secret when the refresh token is rejected", async () => {
    const h = harness({
      respond: async (call, now) => {
        if (call.refreshToken) throw new Error("expired refresh token");
        return { tokens: { token: jwt(now + HOUR, "fresh"), refreshToken: "r" } };
      },
    });
    await h.get();
    const refreshed = await h.get("/api/convex-token?refresh=1");
    expect(refreshed.status).toBe(200);
    expect(h.calls).toEqual([
      { provider: "tailnet", secret: "s3cret" },
      { refreshToken: "r" },
      { provider: "tailnet", secret: "s3cret" },
    ]);
  });

  test("coalesces concurrent requests into one sign-in", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const h = harness({
      respond: async (_call, now) => {
        await gate;
        return { tokens: { token: jwt(now + HOUR, "once"), refreshToken: "r" } };
      },
    });
    const pending = Promise.all([h.get(), h.get(), h.get()]);
    release();
    const results = await pending;
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(h.calls).toHaveLength(1);
  });

  test("?session=1 mints a separate device session and leaves the shared one alone", async () => {
    let n = 0;
    const h = harness({ respond: async (_call, now) => ({ tokens: { token: jwt(now + HOUR, `t${++n}`), refreshToken: `r${n}` } }) });
    const shared = await h.get();
    const own = await h.get("/api/convex-token?session=1");
    expect(own).toEqual({ status: 200, body: { token: jwt(1_001 * HOUR, "t2"), refreshToken: "r2" } as { token: string } });
    expect((await h.get()).body.token).toBe(shared.body.token);
    expect(h.calls).toEqual([{ provider: "tailnet", secret: "s3cret" }, { provider: "tailnet", secret: "s3cret" }]);
  });

  test("refuses a rebound name and another site's page, and answers on loopback and the tailnet", async () => {
    const h = harness({ respond: async (_call, now) => ({ tokens: { token: jwt(now + HOUR, "a"), refreshToken: "r1" } }) });
    const named = (headers: Record<string, string>) => h.get("/api/convex-token?session=1", { ...CONVEX_TOKEN_HEADERS, ...headers });
    expect((await named({ Host: "evil.example:8377" })).status).toBe(403);
    expect((await named({ Host: "" })).status).toBe(403);
    expect((await named({ Host: "127.0.0.1:8377", "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect(h.calls).toEqual([]);
    expect((await named({ Host: "comma.example.ts.net:8447" })).status).toBe(200);
    expect((await named({ Host: "[::1]:8377" })).status).toBe(200);
  });

  test("answers Comma's own page without the header, and no other request that leaves it out", async () => {
    const h = harness({ respond: async (_call, now) => ({ tokens: { token: jwt(now + HOUR, "a"), refreshToken: "r1" } }) });
    const Host = "comma.example.ts.net:8447";
    const refused: Array<Record<string, string>> = [
      { Host }, { Host: "127.0.0.1:8377" }, { Host, "Tailscale-User-Login": "owner@example.com" }, { Host, "X-Comma-Client": " " },
      { Host, "Sec-Fetch-Site": "none" }, { Host, "Sec-Fetch-Site": "same-site" },
    ];
    for (const headers of refused) expect((await h.get("/api/convex-token?session=1", headers)).status).toBe(403);
    expect(h.calls).toEqual([]);
    expect((await h.get("/api/convex-token", { Host, "Sec-Fetch-Site": "same-origin" })).status).toBe(200);
  });

  test("a program tricked into following a redirect to the route gets no session", async () => {
    const h = harness({ respond: async (_call, now) => ({ tokens: { token: jwt(now + HOUR, "a"), refreshToken: "r1" } }) });
    const mini = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: h.fetch });
    const trap = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.redirect(`http://127.0.0.1:${mini.port}/api/convex-token?session=1`, 302) });
    try {
      const response = await fetch(`http://127.0.0.1:${trap.port}/feed`);
      expect([response.redirected, response.status, await response.json()]).toEqual([true, 403, { error: "Forbidden" }]);
      expect(h.calls).toEqual([]);
      expect((await fetch(`http://127.0.0.1:${mini.port}/api/convex-token`, { headers: CONVEX_TOKEN_HEADERS })).status).toBe(200);
    } finally {
      await Promise.all([mini.stop(true), trap.stop(true)]);
    }
  });

  test("returns 503 when unconfigured or when Convex refuses", async () => {
    const unconfigured = harness({
      respond: async () => ({ tokens: null }),
      config: { convexCloudUrl: "https://example.convex.cloud", commaBridgeSecret: null },
    });
    expect(await unconfigured.get()).toEqual({ status: 503, body: { error: "Convex session unavailable" } });
    expect(unconfigured.calls).toEqual([]);

    const refused = harness({ respond: async () => ({ tokens: null }) });
    expect((await refused.get()).status).toBe(503);
  });
});
