import { describe, expect, test } from "bun:test";

import { isIosBuildExpired, planIosRelease } from "./publish-ios-update";

const NOW = Date.parse("2026-12-24T04:00:00Z");

const build = (
  id: string,
  status: string,
  hash: string | null,
  expirationDate: string | null = "2027-01-05T00:00:00Z",
) => ({
  id,
  status,
  fingerprint: hash ? { hash } : null,
  expirationDate,
});

describe("isIosBuildExpired", () => {
  test("detects expired builds and treats missing or future timestamps as active", () => {
    expect(isIosBuildExpired({ expirationDate: "2026-12-23T16:10:29.473Z" }, NOW)).toBe(true);
    expect(isIosBuildExpired({ expirationDate: "2026-12-24T04:00:00Z" }, NOW)).toBe(true);
    expect(isIosBuildExpired({ expirationDate: "2027-01-05T00:00:00Z" }, NOW)).toBe(false);
    expect(isIosBuildExpired({ expirationDate: null }, NOW)).toBe(false);
    expect(isIosBuildExpired({}, NOW)).toBe(false);
  });
});

describe("planIosRelease", () => {
  test("publishes OTA when a non-expired finished build carries the current runtime", () => {
    expect(planIosRelease("abc", [build("old", "FINISHED", "zzz"), build("b1", "FINISHED", "abc")], NOW))
      .toEqual({ kind: "publish", buildId: "b1", expiresAt: "2027-01-05T00:00:00Z" });
  });

  test("flags an expired finished build instead of offering it as a valid install", () => {
    expect(
      planIosRelease(
        "323f7016",
        [build("9103ca72", "FINISHED", "323f7016", "2026-12-23T16:10:29.473Z")],
        NOW,
      ),
    ).toEqual({
      kind: "publish-expired",
      buildId: "9103ca72",
      expiredAt: "2026-12-23T16:10:29.473Z",
    });
  });

  test("prefers an active finished build or in-flight build over an expired finished build", () => {
    expect(
      planIosRelease(
        "abc",
        [
          build("expired", "FINISHED", "abc", "2026-12-23T16:10:29.473Z"),
          build("fresh", "FINISHED", "abc", "2027-01-05T00:00:00Z"),
        ],
        NOW,
      ),
    ).toEqual({ kind: "publish", buildId: "fresh", expiresAt: "2027-01-05T00:00:00Z" });

    expect(
      planIosRelease(
        "abc",
        [
          build("expired", "FINISHED", "abc", "2026-12-23T16:10:29.473Z"),
          build("rebuilding", "IN_PROGRESS", "abc", null),
        ],
        NOW,
      ),
    ).toEqual({ kind: "wait", buildId: "rebuilding" });
  });

  test("waits on an in-flight build for the current runtime instead of starting another", () => {
    expect(planIosRelease("abc", [build("b2", "IN_QUEUE", "abc"), build("old", "FINISHED", "zzz")], NOW))
      .toEqual({ kind: "wait", buildId: "b2" });
  });

  test("starts a build when no build matches, even if an older runtime finished or this one errored", () => {
    expect(planIosRelease("abc", [build("old", "FINISHED", "zzz"), build("bad", "ERRORED", "abc")], NOW))
      .toEqual({ kind: "build" });
    expect(planIosRelease("abc", [build("legacy", "FINISHED", null)], NOW)).toEqual({ kind: "build" });
  });
});
