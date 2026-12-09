import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../../_generated/api";
import { countReads, report } from "../../readCounter.vitest";
import { readTest, seedTodoist, TODOIST } from "../../readFixture.vitest";

// Production: 23,953 calls/day, 32.3 MB/day, 2 documents every call (convex logs n=275, 2026-12-08, about 684 bytes
// each). All 275 came from one performIncrementalSync run, and 247 of them wrote 0 bytes: the sync re-posts items
// Convex already holds unchanged, with force. The steady-state call is that re-post; a real edit is the second case.
const CEILING = 1;
const CHANGED_CEILING = 2;

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 7, 12) }));
afterEach(() => vi.useRealTimers());

// What performIncrementalSync passes for one item.
const synced = {
  id: "itm99999999999999", content: "follow up on venue contract", description: "Synthetic notes", project_id: "prj00000000000003",
  section_id: null, parent_id: null, child_order: 7, priority: 3, due: { date: "2026-12-15", is_recurring: false, string: "Dec 15", lang: "en", timezone: null },
  deadline: null, labels: ["calls"], assigned_by_uid: null, responsible_uid: null, added_by_uid: "", comment_count: 0, checked: false,
  is_deleted: false, added_at: "2026-11-30T10:00:00.000Z", completed_at: null, updated_at: "2026-12-01T09:30:00.000000Z", user_id: "50000001",
};

test("upsertItem billed reads when incremental sync re-posts an item it holds", async () => {
  const t = readTest();
  await t.run((ctx) => seedTodoist(ctx));
  const upsert = (item: Omit<typeof synced, "description"> & { description?: string }) => t.mutation(internal.todoist.internalMutations.upsertItem.upsertItem, { item, force: true });
  const stored = () => t.run((ctx) => ctx.db.query("todoist_items").withIndex("by_todoist_id", (q) => q.eq("todoist_id", synced.id)).unique());
  expect(await upsert(synced)).toBe(true);
  const held = await stored();

  const run = await countReads(() => upsert({ ...synced }));
  expect(await stored()).toEqual(held);
  const edited = { ...synced, content: "follow up on venue contract today", updated_at: "2026-12-07T11:00:00.000000Z" };
  const changed = await countReads(() => upsert(edited));
  expect(await stored()).toEqual({ ...held, content: edited.content, updated_at: edited.updated_at, sync_version: Date.parse(edited.updated_at) });
  // A field Todoist clears is an undefined in the patch, so it still differs from the held row.
  const { description: _, ...cleared } = edited;
  expect(await upsert(cleared)).toBe(true);
  expect((await stored())!.description).toBeUndefined();

  report("todoist/internalMutations/upsertItem:upsertItem", { rows: TODOIST.items + 1, errors: run.errors + changed.errors, work: Number(run.result),
    changedDocs: changed.docs, examined: run.examined, gets: run.gets, patches: run.patches, writes: run.writes, docs: run.docs });
  expect(run.result).toBe(true);
  expect(changed.result).toBe(true);
  expect(changed.patches).toBe(1);
  expect(run.writes + changed.writes).toBe(0);
  expect(run.errors + changed.errors).toBe(0);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
  expect(changed.docs).toBeLessThanOrEqual(CHANGED_CEILING);
}, 120_000);
