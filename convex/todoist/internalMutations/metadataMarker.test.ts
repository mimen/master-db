import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { internal } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);

test("upsertItem and updateItem reject with retiredByReap22 (stage 1)", async () => {
  const t = convexTest(schema, modules);
  const item = {
    id: "i1",
    content: "plan the lineup",
    project_id: "p1",
    section_id: null,
    parent_id: null,
    child_order: 0,
    priority: 1,
    labels: [] as string[],
    comment_count: 0,
    checked: false,
    is_deleted: false,
    added_at: "2026-12-01",
    user_id: "u",
    updated_at: "2026-12-01T00:00:00Z",
  };

  await expect(
    t.mutation(internal.todoist.internalMutations.upsertItem.upsertItem, { item }),
  ).rejects.toThrow("retiredByReap22: todoist/internalMutations/upsertItem:upsertItem");

  await expect(
    t.mutation(internal.todoist.internalMutations.updateItem.updateItem, {
      todoistId: "i1",
      updates: { content: "* plan the lineup" },
    }),
  ).rejects.toThrow("retiredByReap22: todoist/internalMutations/updateItem:updateItem");
});
