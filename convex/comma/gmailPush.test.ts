import { afterEach, describe, expect, test, vi } from "vitest";

import { resetGoogleCertsCache, verifyGoogleOidc } from "./gmailPush";

const b64url = (value: string) =>
  btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetGoogleCertsCache();
});

describe("verifyGoogleOidc", () => {
  const expected = { audience: "https://example.convex.site/comma/gmail/push", email: "push@example.iam.gserviceaccount.com" };

  test("rejects tokens that do not have exactly three dot-separated segments", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const head = b64url(JSON.stringify({ alg: "RS256", kid: "k1" }));
    const body = b64url(JSON.stringify({ iss: "https://accounts.google.com", aud: expected.audience, email: expected.email, email_verified: true, iat: 100, exp: 200 }));
    expect(await verifyGoogleOidc(`${head}.${body}.sig.extra`, expected, 150)).toBeNull();
    expect(await verifyGoogleOidc(`${head}.${body}`, expected, 150)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("returns null instead of throwing on invalid base64url signature", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const head = b64url(JSON.stringify({ alg: "RS256", kid: "k1" }));
    const body = b64url(JSON.stringify({ iss: "https://accounts.google.com", aud: expected.audience, email: expected.email, email_verified: true, iat: 100, exp: 200 }));
    expect(await verifyGoogleOidc(`${head}.${body}.!!!not-base64!!!`, expected, 150)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("rate-limits Google JWKS refreshes when unknown kids arrive within the cooldown window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ keys: [{ kid: "known-1" }] }), { status: 200 }));
    const body = b64url(JSON.stringify({ iss: "https://accounts.google.com", aud: expected.audience, email: expected.email, email_verified: true, iat: 100, exp: 200 }));
    const sig = b64url("sig");

    expect(await verifyGoogleOidc(`${b64url(JSON.stringify({ alg: "RS256", kid: "miss-1" }))}.${body}.${sig}`, expected, 150)).toBeNull();
    expect(await verifyGoogleOidc(`${b64url(JSON.stringify({ alg: "RS256", kid: "miss-2" }))}.${body}.${sig}`, expected, 150)).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_000);
    expect(await verifyGoogleOidc(`${b64url(JSON.stringify({ alg: "RS256", kid: "miss-3" }))}.${body}.${sig}`, expected, 150)).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
