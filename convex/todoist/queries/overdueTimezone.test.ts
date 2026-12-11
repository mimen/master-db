import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { api } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);

test("overdue queries reject with retiredByReap22 (stage 1)", async () => {
  const t = convexTest(schema, modules);
  const args = { timezoneOffsetMinutes: -420, now: Date.UTC(2026, 9, 16, 1) };

  await expect(
    t.query(api.todoist.queries.getOverdueItems.getOverdueItems, args),
  ).rejects.toThrow("retiredByReap22: todoist/queries/getOverdueItems:getOverdueItems");
  await expect(
    t.query(api.todoist.computed.queries.getAllListCounts.getAllListCounts, args),
  ).rejects.toThrow("retiredByReap22: todoist/computed/queries/getAllListCounts:getAllListCounts");
});
