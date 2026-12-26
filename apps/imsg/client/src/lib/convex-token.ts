import { CONVEX_TOKEN_HEADERS } from "@shared/convex-token-request";

import { takeBootToken } from "./boot-handoff";
import type { OwnSession } from "./own-session";
import { signIn } from "./sign-in";

const RETRY_DELAYS_MS = [250, 750, 2000, 5000];
/** A fetch to a Mini that is off the tailnet hangs on TCP for over a minute. */
const MINI_TIMEOUT_MS = 5000;
/** A laptop that just woke reaches Convex before the tailnet is back, so its own session starts here. */
const SLOW_MINI_MS = 1000;

const NO_OWN_SESSION: OwnSession = { renew: async () => undefined, keepFresh: async () => {} };

/** Between tries. A network that comes back ends the wait. */
const pause = (ms: number) => new Promise<void>((resolve) => {
  const done = () => {
    clearTimeout(timer);
    globalThis.removeEventListener?.("online", done);
    resolve();
  };
  const timer = setTimeout(done, ms);
  globalThis.addEventListener?.("online", done);
});

/**
 * The Mini's session token. When the Mini doesn't answer, the device's own session (own-session.ts) keeps Convex
 * signed in without it. The first unforced call uses the request index.html already started, if any.
 *
 * Convex takes a null token as signed out, runs every query without one, and never asks again: the page crashes on the
 * first guarded read, and the device copy erases itself minutes later. So null is only for a real no, when Convex
 * refused the device's own session and the Mini gave nothing either. While neither can be asked, this keeps asking.
 */
export function fetchAccessToken(...args: Parameters<typeof askForToken>): Promise<string | null> {
  return askForToken(...args).finally(() => signIn.set("answered"));
}

async function askForToken(
  baseUrl: string,
  { forceRefreshToken }: { forceRefreshToken: boolean },
  fetcher: typeof fetch = fetch,
  sleep: (ms: number) => Promise<void> = pause,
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
    const answer = await raceTimeout(request, SLOW_MINI_MS, null);
    if (typeof answer === "string") return fromMini(answer);
    const ownToken = await raceTimeout(own.renew(), MINI_TIMEOUT_MS, undefined);
    if (ownToken) return ownToken;
    const late = await raceTimeout(request, MINI_TIMEOUT_MS, null);
    if (late !== null) return fromMini(late);
  }
  let refused = false;
  for (let attempt = 0; ; attempt++) {
    const quick = attempt < RETRY_DELAYS_MS.length;
    const request = readToken(fetchWithTimeout(fetcher, `${baseUrl}/api/convex-token${forceRefreshToken ? "?refresh=1" : ""}`));
    const answer = attempt === 0 ? await raceTimeout(request, SLOW_MINI_MS, null) : await request;
    if (typeof answer === "string") return fromMini(answer);
    if (attempt === 0 || !quick) {
      const ownToken = await raceTimeout(own.renew(), MINI_TIMEOUT_MS, undefined);
      if (ownToken) return ownToken;
      if (ownToken === null) refused = true;
      const late = await request;
      if (late !== null) return fromMini(late);
      if (!refused) signIn.set("unreachable");
    }
    if (!quick && refused) return null;
    await sleep(quick ? RETRY_DELAYS_MS[attempt] : MINI_TIMEOUT_MS);
  }
}

function raceTimeout<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<F>((resolve) => { timer = setTimeout(() => resolve(fallback), ms); }),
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
