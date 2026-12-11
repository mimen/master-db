import { expect, test } from "vitest";

import { internal } from "../../_generated/api";
import { readTest } from "../../readFixture.vitest";

const synced = {
  id: "itm99999999999999",
  content: "follow up on venue contract",
  description: "Synthetic notes",
  project_id: "prj00000000000003",
  section_id: null,
  parent_id: null,
  child_order: 7,
  priority: 3,
  due: { date: "2026-12-15", is_recurring: false, string: "Dec 15", lang: "en", timezone: null },
  deadline: null,
  labels: ["calls"],
  assigned_by_uid: null,
  responsible_uid: null,
  added_by_uid: "",
  comment_count: 0,
  checked: false,
  is_deleted: false,
  added_at: "2026-11-30T10:00:00.000Z",
  completed_at: null,
  updated_at: "2026-12-01T09:30:00.000000Z",
  user_id: "50000001",
};

test("upsertItem rejects with retiredByReap22 (stage 1)", async () => {
  const t = readTest();
  await expect(
    t.mutation(internal.todoist.internalMutations.upsertItem.upsertItem, { item: synced, force: true }),
  ).rejects.toThrow("retiredByReap22: todoist/internalMutations/upsertItem:upsertItem");
});
