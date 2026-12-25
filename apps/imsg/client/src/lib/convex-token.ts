import { CONVEX_TOKEN_HEADERS } from "@shared/convex-token-request";

import { takeBootToken } from "./boot-handoff";
import type { OwnSession } from "./own-session";

const RETRY_DELAYS_MS = [250, 750, 2000, 5000];
/** A fetch to a Mini that is off the tailnet hangs on TCP for over a minute. */
const MINI_TIMEOUT_MS = 5000;
/** A laptop that just woke reaches Convex before the tailnet is back, so its own session starts here. */
const SLOW_MINI_MS = 1000;

const NO_OWN_SESSION: OwnSession = { renew: async () => null, keepFresh: async () => {} };

/**
 * The Mini's session token. Convex treats a null token as signed out and runs every
 * query unauthenticated, which throws on the first guarded read, so a Mini restart or
 * deploy blip is retried here before null is ever returned. The first unforced call
 * uses the request index.html already started, if any. When the Mini doesn't answer,
 * the device's own session (own-session.ts) keeps Convex signed in without it.
 */
export async function fetchAccessToken(
  baseUrl: string,
  { forceRefreshToken }: { forceRefreshToken: boolean },
  fetcher: typeof fetch = fetch,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  takePrefetched: () => Promise<Response> | undefined = takeBootToken,
  own: OwnSession = NO_OWN_SESSION,
): Promise<string | null> {
  const fromMini = (token: string) => {
    void own.keepFresh();
    return token;
  };
  const prefetched = forceRefreshToken ? undefined : takePrefetched();
  if (prefetched) {
    const request = readToken(prefetched);
    const answer = await raceTimeout(request, SLOW_MINI_MS);
    if (typeof answer === "string") return fromMini(answer);
    const ownToken = await own.renew();
    if (ownToken !== null) return ownToken;
    const late = await raceTimeout(request, MINI_TIMEOUT_MS);
    if (late !== null) return fromMini(late);
  }
  for (let attempt = 0; ; attempt++) {
    const request = readToken(fetchWithTimeout(fetcher, `${baseUrl}/api/convex-token${forceRefreshToken ? "?refresh=1" : ""}`));
    const answer = attempt === 0 ? await raceTimeout(request, SLOW_MINI_MS) : await request;
    if (typeof answer === "string") return fromMini(answer);
    if (attempt === 0) {
      const ownToken = await own.renew();
      if (ownToken !== null) return ownToken;
      const late = await request;
      if (late !== null) return fromMini(late);
    }
    if (attempt >= RETRY_DELAYS_MS.length) return null;
    await sleep(RETRY_DELAYS_MS[attempt]);
  }
}

function raceTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function fetchWithTimeout(fetcher: typeof fetch, url: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MINI_TIMEOUT_MS);
  return fetcher(url, { signal: controller.signal, headers: CONVEX_TOKEN_HEADERS }).finally(() => clearTimeout(timer));
}

async function readToken(request: Promise<Response>): Promise<string | null> {
  try {
    const response = await request;
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return body !== null && typeof body === "object" && "token" in body && typeof body.token === "string"
      ? body.token : null;
  } catch {
    return null;
  }
}
