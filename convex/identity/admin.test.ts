import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { migratePersonTagsRef, migratePriorityToNumericRef, rederiveLockedStructuredNamesRef } from "./testRefs.vitest";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);

describe("retired identity migrations", () => {
  test.each([
    ["migratePriorityToNumeric", migratePriorityToNumericRef],
    ["migratePersonTags", migratePersonTagsRef],
    ["rederiveLockedStructuredNames", rederiveLockedStructuredNamesRef],
  ] as const)("%s rejects with retiredByReap39", async (name, ref) => {
    const t = convexTest(schema, modules);
    await expect(t.mutation(ref, {})).rejects.toThrow(`retiredByReap39: identity/admin:${name}`);
  });
});
