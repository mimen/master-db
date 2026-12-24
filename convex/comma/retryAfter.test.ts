import { afterEach, describe, expect, test, vi } from "vitest";

import { parseRetryAfterSeconds } from "./retryAfter";

afterEach(() => {
  vi.useRealTimers();
});

describe("parseRetryAfterSeconds", () => {
  test("parses positive numeric seconds and clamps bounds", () => {
    expect(parseRetryAfterSeconds("12")).toBe(12);
    expect(parseRetryAfterSeconds(" 0 ")).toBe(1);
    expect(parseRetryAfterSeconds("1.2")).toBe(2);
    expect(parseRetryAfterSeconds("99999")).toBe(3600);
  });

  test("parses HTTP-date values relative to now", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T12:00:00.000Z"));
    expect(parseRetryAfterSeconds("Thu, 24 Dec 2026 12:01:30 GMT")).toBe(90);
    expect(parseRetryAfterSeconds("Thu, 24 Dec 2026 11:59:00 GMT")).toBe(1);
    expect(parseRetryAfterSeconds("Fri, 25 Dec 2026 12:00:00 GMT")).toBe(3600);
  });

  test("falls back on missing or malformed headers instead of returning NaN", () => {
    expect(parseRetryAfterSeconds(null)).toBe(30);
    expect(parseRetryAfterSeconds(undefined, 45)).toBe(45);
    expect(parseRetryAfterSeconds("")).toBe(30);
    expect(parseRetryAfterSeconds("not-a-number")).toBe(30);
    expect(parseRetryAfterSeconds("-10")).toBe(30);
    expect(parseRetryAfterSeconds("NaN")).toBe(30);
  });
});
