import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import type { Hono } from "hono";

import { CONVEX_TOKEN_CALLER_HEADER } from "../shared/convex-token-request";
import type { Config } from "./config";

// Declared locally: importing @convex-dev/auth/server pulls its DOM-flavoured
// types into the server project and breaks unrelated BodyInit call sites.
type Tokens = { token: string; refreshToken: string };
type SignInAction = FunctionReference<
  "action",
  "public",
  { provider: string; params: { secret: string } } | { refreshToken: string },
  { tokens?: Tokens | null }
>;

export type ConvexAuthClient = {
  action: (reference: SignInAction, args: FunctionArgs<SignInAction>) => Promise<FunctionReturnType<SignInAction>>;
};

const signIn: SignInAction = makeFunctionReference("auth:signIn");
const REFRESH_MARGIN_MS = 10 * 60 * 1000;
const TAILNET_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net$/;

function extractHostname(hostValue: string): string | null {
  const trimmed = hostValue.trim().toLowerCase();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (trimmed.startsWith("[")) {
    const close = trimmed.indexOf("]");
    if (close < 0) return null;
    const rest = trimmed.slice(close + 1);
    if (rest && !/^:\d+$/.test(rest)) return null;
    return trimmed.slice(1, close);
  }
  const colon = trimmed.indexOf(":");
  if (colon >= 0) {
    if (!/^:\d+$/.test(trimmed.slice(colon))) return null;
    return trimmed.slice(0, colon);
  }
  return trimmed;
}

/**
 * The request came to loopback or Tailscale Serve (*.ts.net) by name, which a rebound DNS name does not, and its caller
 * meant to ask: Comma's own page, which the browser marks same-origin, or a caller that names itself. A redirect can do
 * neither. Tailscale's login header is no proof of that, because it says whose machine asked, and the Mini is signed in too.
 */
export function isAllowedTokenRequest({ headers, url }: Pick<Request, "headers" | "url">): boolean {
  const site = headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (site === "cross-site") return false;
  if (site !== "same-origin" && !headers.get(CONVEX_TOKEN_CALLER_HEADER)?.trim()) return false;
  const hostname = extractHostname(headers.get("host") ?? new URL(url).host);
  if (!hostname) return false;
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || TAILNET_HOST.test(hostname);
}

function tokenExpiry(token: string): number {
  const payload = token.split(".")[1];
  if (!payload) throw new Error("Invalid Convex token");
  const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  if (typeof claims !== "object" || claims === null || !("exp" in claims)
    || typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) {
    throw new Error("Invalid Convex token expiry");
  }
  return claims.exp * 1000;
}

export function registerConvexTokenRoute(
  app: Hono,
  config: Pick<Config, "convexCloudUrl" | "commaBridgeSecret">,
  deps: { client?: ConvexAuthClient; now?: () => number } = {},
): void {
  const client = deps.client ?? (config.convexCloudUrl ? new ConvexHttpClient(config.convexCloudUrl) : null);
  const now = deps.now ?? Date.now;
  let session: (Tokens & { expiresAt: number }) | null = null;
  let inFlight: Promise<string> | null = null;

  function store(result: FunctionReturnType<SignInAction>): string {
    if (!result.tokens) throw new Error("Convex did not issue a session");
    const expiresAt = tokenExpiry(result.tokens.token);
    if (!Number.isFinite(expiresAt) || expiresAt <= now()) throw new Error("Convex issued an invalid token expiry");
    session = { ...result.tokens, expiresAt };
    return result.tokens.token;
  }

  app.get("/api/convex-token", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!isAllowedTokenRequest(c.req.raw)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    const secret = config.commaBridgeSecret;
    if (!config.convexCloudUrl || !secret || !client) {
      return c.json({ error: "Convex session unavailable" }, 503);
    }
    try {
      // A device's own session, which it renews against Convex itself while the Mini is down.
      // Never stored here: a refresh token used by two holders gets its whole session revoked.
      if (c.req.query("session") === "1") {
        const { tokens } = await client.action(signIn, { provider: "tailnet", params: { secret } });
        if (!tokens) throw new Error("Convex did not issue a session");
        return c.json(tokens);
      }
      if (!inFlight && (c.req.query("refresh") === "1" || !session || session.expiresAt - now() <= REFRESH_MARGIN_MS)) {
        const previous = session;
        session = null;
        inFlight = (async () => {
          if (previous) {
            try {
              return store(await client.action(signIn, { refreshToken: previous.refreshToken }));
            } catch {
              return store(await client.action(signIn, { provider: "tailnet", params: { secret } }));
            }
          }
          return store(await client.action(signIn, { provider: "tailnet", params: { secret } }));
        })().finally(() => { inFlight = null; });
      }
      const token = inFlight ? await inFlight : session?.token;
      if (!token) throw new Error("Convex session unavailable");
      return c.json({ token });
    } catch {
      return c.json({ error: "Convex session unavailable" }, 503);
    }
  });
}
