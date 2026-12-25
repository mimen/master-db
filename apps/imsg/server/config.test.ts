import { describe, expect, test } from "bun:test";

import { shouldRunBackgroundServices } from "./config";

describe("shouldRunBackgroundServices", () => {
  test("runs by default for production Mini server", () => {
    expect(shouldRunBackgroundServices({})).toBe(true);
    expect(shouldRunBackgroundServices({ COMMA_BRANCH_MANIFEST_PATH: "   " })).toBe(true);
    expect(shouldRunBackgroundServices({ COMMA_DISABLE_BACKGROUND_SERVICES: "0" })).toBe(true);
  });

  test("disables background services for branch preview manifests or explicit opt-out", () => {
    expect(shouldRunBackgroundServices({ COMMA_BRANCH_MANIFEST_PATH: "/tmp/manifest.json" })).toBe(false);
    expect(shouldRunBackgroundServices({ COMMA_DISABLE_BACKGROUND_SERVICES: "1" })).toBe(false);
  });
});
