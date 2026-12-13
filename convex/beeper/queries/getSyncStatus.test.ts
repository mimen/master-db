import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);

describe("getSyncStatus (REAP-35 stage 1)", () => {
  test("rejects with retiredByReap35", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.query(internal.beeper.queries.getSyncStatus.getSyncStatus, {}),
    ).rejects.toThrow("retiredByReap35: beeper/queries/getSyncStatus:getSyncStatus");
  });
});
