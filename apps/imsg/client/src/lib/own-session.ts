import AsyncStorage from "@react-native-async-storage/async-storage";
import { CONVEX_TOKEN_HEADERS } from "@shared/convex-token-request";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";

/**
 * This device's own Convex session, held for when the Mini can't hand out its shared token.
 * Convex Auth revokes a whole session when a used refresh token is replayed, so the device
 * never shares one: the Mini mints it (`?session=1`), the device alone renews it against
 * Convex, and a fresh one replaces it weekly, well inside the session's 30-day life.
 */
export type OwnSession = {
  /** A token from the stored session, renewed against Convex. Null when Convex refused it, undefined when there is none or Convex couldn't be asked. */
  renew: () => Promise<string | null | undefined>;
  /** Mints a replacement from the Mini when the stored session is missing or a week old. */
  keepFresh: () => Promise<void>;
};

type Tokens = { token: string; refreshToken: string };
type Stored = { refreshToken: string; mintedAt: number };

export const OWN_SESSION_KEY = "comma.convex.ownSession";
const REPLACE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** On Wi-Fi that reaches nothing a request can hang for minutes, and would keep the next one waiting. */
const RENEW_TIMEOUT_MS = 20_000;

export type OwnSessionDeps = {
  storage: { getItem: (key: string) => Promise<string | null>; setItem: (key: string, value: string) => Promise<void> };
  /** The Mini's fresh session, or null. */
  mint: () => Promise<Tokens | null>;
  /** Convex's renewal; null means the session is gone, a throw means Convex was unreachable. */
  refresh: (refreshToken: string) => Promise<Tokens | null>;
  now: () => number;
  /** Serialises rotations across tabs (Web Locks on web) so a refresh token is never replayed. */
  lock?: <T>(fn: () => Promise<T>) => Promise<T>;
};

function parse(raw: string | null): Stored | null {
  try {
    const value: unknown = raw === null ? null : JSON.parse(raw);
    return value !== null && typeof value === "object" && "refreshToken" in value && typeof value.refreshToken === "string"
      && "mintedAt" in value && typeof value.mintedAt === "number"
      ? { refreshToken: value.refreshToken, mintedAt: value.mintedAt } : null;
  } catch {
    return null;
  }
}

function isTokens(value: unknown): value is Tokens {
  return value !== null && typeof value === "object" && "token" in value && typeof value.token === "string"
    && "refreshToken" in value && typeof value.refreshToken === "string";
}

export function createOwnSession({ storage, mint, refresh, now, lock }: OwnSessionDeps): OwnSession {
  let minting: Promise<void> | null = null;
  let renewing: Promise<string | null | undefined> | null = null;
  let tail: Promise<unknown> = Promise.resolve();
  const read = async () => parse(await storage.getItem(OWN_SESSION_KEY));
  const save = (stored: Stored) => storage.setItem(OWN_SESSION_KEY, JSON.stringify(stored));
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = () => (lock ? lock(fn) : fn());
    const next = tail.then(run, run);
    tail = next.catch(() => {});
    return next;
  };

  return {
    renew() {
      // One at a time: whoever waited too long for an answer and asks again gets that same answer.
      renewing ??= exclusive(async () => {
        const stored = await read();
        if (!stored) return undefined;
        const tokens = await Promise.race([
          refresh(stored.refreshToken),
          new Promise<never>((_, reject) => { setTimeout(() => reject(new Error("Convex didn't answer")), RENEW_TIMEOUT_MS); }),
        ]);
        // A refused session is kept, so that Convex refuses it again after a reload, and dated so that the Mini replaces it.
        await save(tokens ? { refreshToken: tokens.refreshToken, mintedAt: stored.mintedAt } : { ...stored, mintedAt: 0 }).catch(() => undefined);
        return tokens ? tokens.token : null;
      }).catch(() => undefined).finally(() => { renewing = null; });
      return renewing;
    },
    keepFresh() {
      minting ??= (async () => {
        const stored = await read();
        if (stored && now() - stored.mintedAt < REPLACE_AFTER_MS) return;
        const tokens = await mint().catch(() => null);
        if (!tokens) return;
        await exclusive(async () => {
          const latest = await read();
          if (latest && now() - latest.mintedAt < REPLACE_AFTER_MS) return;
          await save({ refreshToken: tokens.refreshToken, mintedAt: now() });
        });
      })().catch(() => {}).finally(() => { minting = null; });
      return minting;
    },
  };
}

const signIn = makeFunctionReference<"action", { refreshToken: string }, { tokens?: Tokens | null }>("auth:signIn");

/** On web the session is sealed (sealed-items.ts). That code loads with the first use, after the page has painted. */
function sealedLater(): OwnSessionDeps["storage"] {
  let items: Promise<OwnSessionDeps["storage"]> | null = null;
  const load = () => items ??= import("./sealed-items").then(({ sealedItems }) => sealedItems(AsyncStorage));
  return {
    getItem: async (key) => await (await load()).getItem(key),
    setItem: async (key, value) => await (await load()).setItem(key, value),
  };
}

export function deviceOwnSession(baseUrl: string, convexUrl: string): OwnSession {
  const convex = new ConvexHttpClient(convexUrl);
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  return createOwnSession({
    storage: typeof document === "undefined" ? AsyncStorage : sealedLater(),
    mint: async () => {
      const response = await fetch(`${baseUrl}/api/convex-token?session=1`, { headers: CONVEX_TOKEN_HEADERS });
      const body: unknown = response.ok ? await response.json() : null;
      return isTokens(body) ? body : null;
    },
    refresh: async (refreshToken) => (await convex.action(signIn, { refreshToken })).tokens ?? null,
    now: Date.now,
    lock: locks ? (fn) => locks.request(OWN_SESSION_KEY, fn) : undefined,
  });
}
