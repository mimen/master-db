import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { api } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);

test("fixed-timezone due queries reject with retiredByReap22 (stage 1)", async () => {
  const t = convexTest(schema, modules);
  const args = { timezoneOffsetMinutes: -480, now: Date.UTC(2026, 10, 2, 4) };

  await expect(
    t.query(api.todoist.queries.getDueTodayItems.getDueTodayItems, args),
  ).rejects.toThrow("retiredByReap22: todoist/queries/getDueTodayItems:getDueTodayItems");
  await expect(
    t.query(api.todoist.queries.getOverdueItems.getOverdueItems, args),
  ).rejects.toThrow("retiredByReap22: todoist/queries/getOverdueItems:getOverdueItems");
  await expect(
    t.query(api.todoist.queries.getDueNext7DaysItems.getDueNext7DaysItems, args),
  ).rejects.toThrow("retiredByReap22: todoist/queries/getDueNext7DaysItems:getDueNext7DaysItems");
  await expect(
    t.query(api.todoist.computed.queries.getAllListCounts.getAllListCounts, args),
  ).rejects.toThrow("retiredByReap22: todoist/computed/queries/getAllListCounts:getAllListCounts");
});
