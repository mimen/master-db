import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { internal } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);
const setup = () => convexTest(schema, modules);
const marker = (t: ReturnType<typeof setup>, todoist_id: string) =>
  t.run(async (ctx) => (await ctx.db.query("todoist_items").withIndex("by_todoist_id", (q) => q.eq("todoist_id", todoist_id)).unique())!.is_project_metadata);

test("upsertItem and updateItem keep the marker in step with labels and content", async () => {
  const t = setup();
  const item = { id: "i1", content: "plan the lineup", project_id: "p1", section_id: null, parent_id: null, child_order: 0, priority: 1,
    labels: [] as string[], comment_count: 0, checked: false, is_deleted: false, added_at: "2026-12-01", user_id: "u", updated_at: "2026-12-01T00:00:00Z" };
  const update = (updates: { content?: string; labels?: string[] }) =>
    t.mutation(internal.todoist.internalMutations.updateItem.updateItem, { todoistId: "i1", updates });

  await t.mutation(internal.todoist.internalMutations.upsertItem.upsertItem, { item });
  expect(await marker(t, "i1")).toBe(false);
  await t.mutation(internal.todoist.internalMutations.upsertItem.upsertItem, { item: { ...item, labels: ["project-metadata"], updated_at: "2026-12-02T00:00:00Z" } });
  expect(await marker(t, "i1")).toBe(true);
  await update({ labels: ["errand"] });
  expect(await marker(t, "i1")).toBe(false);
  await update({ content: "* plan the lineup" });
  expect(await marker(t, "i1")).toBe(true);
  await update({ labels: [] });
  expect(await marker(t, "i1")).toBe(true);
  await update({ content: "plan the lineup" });
  expect(await marker(t, "i1")).toBe(false);
});
