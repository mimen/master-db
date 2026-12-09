import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { internal } from "../_generated/api";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);

const setup = () => convexTest(schema, modules);
const base = { child_order: 0, priority: 1, comment_count: 0, checked: false, is_deleted: false, added_at: "2026-12-01", user_id: "u", sync_version: 1 };
const marker = (t: ReturnType<typeof setup>, todoist_id: string) =>
  t.run(async (ctx) => (await ctx.db.query("todoist_items").withIndex("by_todoist_id", (q) => q.eq("todoist_id", todoist_id)).unique())!.is_project_metadata ?? null);

test("the backfill stamps rows written before the marker, and a rerun changes nothing", async () => {
  const t = setup();
  await t.run(async (ctx) => {
    await ctx.db.insert("todoist_items", { ...base, todoist_id: "star", content: "* project info", labels: [] });
    await ctx.db.insert("todoist_items", { ...base, todoist_id: "label", content: "info", labels: ["project-metadata"], is_deleted: true });
    await ctx.db.insert("todoist_items", { ...base, todoist_id: "plain", content: "buy milk", labels: ["errand"] });
    await ctx.db.insert("todoist_items", { ...base, todoist_id: "stale", content: "was * once", labels: [], is_project_metadata: true });
    await ctx.db.insert("todoist_items", { ...base, todoist_id: "current", content: "* current", labels: [], is_project_metadata: true });
  });
  const run = (dryRun: boolean) => t.action(internal.todoist.migrations.runMetadataMarkerBackfill, { dryRun, limit: 2 });

  expect(await run(true)).toEqual({ scanned: 5, changed: 4 });
  expect(await marker(t, "star")).toBeNull();
  expect(await run(false)).toEqual({ scanned: 5, changed: 4 });
  expect(await Promise.all(["star", "label", "plain", "stale", "current"].map((id) => marker(t, id)))).toEqual([true, true, false, false, true]);
  expect(await run(false)).toEqual({ scanned: 5, changed: 0 });
});
