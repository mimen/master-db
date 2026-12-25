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
