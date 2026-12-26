import { expect, test } from "bun:test";

import { createOwnSession, OWN_SESSION_KEY, type OwnSessionDeps } from "./own-session";

const DAY = 24 * 60 * 60 * 1000;

function harness(overrides: Partial<OwnSessionDeps> = {}) {
  const items = new Map<string, string>();
  let clock = 100 * DAY;
  const mints: number[] = [];
  const refreshes: string[] = [];
  let n = 0;
  const session = createOwnSession({
    storage: {
      getItem: async (key) => items.get(key) ?? null,
      setItem: async (key, value) => { items.set(key, value); },
    },
    mint: async () => { mints.push(clock); n++; return { token: `minted-${n}`, refreshToken: `r${n}` }; },
    refresh: async (refreshToken) => { refreshes.push(refreshToken); n++; return { token: `renewed-${n}`, refreshToken: `r${n}` }; },
    now: () => clock,
    ...overrides,
  });
  return {
    session, items, mints, refreshes,
    advance: (ms: number) => { clock += ms; },
    stored: () => JSON.parse(items.get(OWN_SESSION_KEY) ?? "null") as { refreshToken: string; mintedAt: number } | null,
  };
}

test("without a stored session there is nothing to renew", async () => {
  const h = harness();
  expect(await h.session.renew()).toBeUndefined();
  expect(h.refreshes).toEqual([]);
});

test("mints once, renews with the rotated refresh token, and keeps the mint time", async () => {
  const h = harness();
  await h.session.keepFresh();
  await h.session.keepFresh();
  expect(h.mints).toHaveLength(1);
  const mintedAt = h.stored()!.mintedAt;

  expect(await h.session.renew()).toBe("renewed-2");
  expect(await h.session.renew()).toBe("renewed-3");
  expect(h.refreshes).toEqual(["r1", "r2"]);
  expect(h.stored()).toEqual({ refreshToken: "r3", mintedAt });
});

test("replaces the session after a week so it never reaches Convex's 30-day limit", async () => {
  const h = harness();
  await h.session.keepFresh();
  h.advance(6 * DAY);
  await h.session.keepFresh();
  expect(h.mints).toHaveLength(1);
  h.advance(2 * DAY);
  await h.session.keepFresh();
  expect(h.mints).toHaveLength(2);
});

test("an unreachable Convex has not refused the session, which is kept for the next try", async () => {
  const h = harness({ refresh: async () => { throw new Error("offline"); } });
  await h.session.keepFresh();
  expect(await h.session.renew()).toBeUndefined();
  expect(h.stored()?.refreshToken).toBe("r1");
});

test("a revoked session is refused again after a reload, until the Mini replaces it", async () => {
  const h = harness({ refresh: async (refreshToken) => (refreshToken === "r1" ? null : { token: "renewed", refreshToken: "r9" }) });
  await h.session.keepFresh();
  expect(await h.session.renew()).toBeNull();
  expect(await h.session.renew(), "what the next page load asks").toBeNull();
  await h.session.keepFresh();
  expect(h.mints).toHaveLength(2);
  expect(await h.session.renew()).toBe("renewed");
});

test("two that ask at once share one renewal, so no refresh token is used twice", async () => {
  const h = harness();
  await h.session.keepFresh();
  expect(await Promise.all([h.session.renew(), h.session.renew()])).toEqual(["renewed-2", "renewed-2"]);
  expect(h.refreshes).toEqual(["r1"]);
});

test("a Mini that can't mint leaves the stored session alone", async () => {
  const h = harness({ mint: async () => { throw new Error("down"); } });
  await h.session.keepFresh();
  expect(h.stored()).toBeNull();
});

test("concurrent renew calls share one refresh instead of replaying a single-use token", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let count = 0;
  const h = harness({
    refresh: async (refreshToken) => {
      h.refreshes.push(refreshToken);
      await gate;
      count++;
      return { token: `renewed-${count}`, refreshToken: `r-next-${count}` };
    },
  });
  await h.session.keepFresh();

  const first = h.session.renew();
  const second = h.session.renew();
  release();
  expect(await Promise.all([first, second])).toEqual(["renewed-1", "renewed-1"]);
  expect(h.refreshes).toEqual(["r1"]);
  expect(h.stored()?.refreshToken).toBe("r-next-1");
});

test("cross-tab lock serialises rotations so two tabs never replay the same refresh token", async () => {
  const items = new Map<string, string>();
  let clock = 100 * DAY;
  const seen = new Set<string>();
  const refreshes: string[] = [];
  let n = 0;
  let lockTail: Promise<unknown> = Promise.resolve();
  const sharedLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = lockTail.then(fn, fn);
    lockTail = next.catch(() => {});
    return next;
  };
  const sharedDeps: OwnSessionDeps = {
    storage: {
      getItem: async (key) => items.get(key) ?? null,
      setItem: async (key, value) => { items.set(key, value); },
    },
    mint: async () => { n++; return { token: `minted-${n}`, refreshToken: `r${n}` }; },
    refresh: async (refreshToken) => {
      refreshes.push(refreshToken);
      if (seen.has(refreshToken)) return null; // Convex revokes on replay
      seen.add(refreshToken);
      await Promise.resolve();
      n++;
      return { token: `renewed-${n}`, refreshToken: `r${n}` };
    },
    now: () => clock,
    lock: sharedLock,
  };
  const tabA = createOwnSession(sharedDeps);
  const tabB = createOwnSession(sharedDeps);
  await tabA.keepFresh();

  const [a, b] = await Promise.all([tabA.renew(), tabB.renew()]);
  expect(a).toBe("renewed-2");
  expect(b).toBe("renewed-3");
  expect(refreshes).toEqual(["r1", "r2"]);
});

test("a slow mint never blocks renew, and two racing mints do not overwrite a fresher session", async () => {
  let releaseMint!: () => void;
  const mintGate = new Promise<void>((r) => { releaseMint = r; });
  let mintCalls = 0;
  const h = harness({
    mint: async () => {
      mintCalls++;
      if (mintCalls === 2) await mintGate;
      return { token: `minted-${mintCalls}`, refreshToken: `m${mintCalls}` };
    },
  });
  await h.session.keepFresh();
  h.advance(8 * DAY);

  const slowKeepFresh = h.session.keepFresh();
  expect(await h.session.renew()).toBe("renewed-1");
  releaseMint();
  await slowKeepFresh;
  expect(h.stored()?.refreshToken).toBe("m2");
});
