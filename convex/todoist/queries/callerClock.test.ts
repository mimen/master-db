import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { api } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);
const MAY_1 = Date.UTC(2026, 4, 1, 12);

test("due list and count queries reject with retiredByReap22 (stage 1)", async () => {
  const t = convexTest(schema, modules);

  await expect(
    t.query(api.todoist.queries.getDueTodayItems.getDueTodayItems, { now: MAY_1 }),
  ).rejects.toThrow("retiredByReap22: todoist/queries/getDueTodayItems:getDueTodayItems");
  await expect(
    t.query(api.todoist.queries.getOverdueItems.getOverdueItems, { now: MAY_1 }),
  ).rejects.toThrow("retiredByReap22: todoist/queries/getOverdueItems:getOverdueItems");
  await expect(
    t.query(api.todoist.computed.queries.getAllListCounts.getAllListCounts, { now: MAY_1 }),
  ).rejects.toThrow("retiredByReap22: todoist/computed/queries/getAllListCounts:getAllListCounts");
});
