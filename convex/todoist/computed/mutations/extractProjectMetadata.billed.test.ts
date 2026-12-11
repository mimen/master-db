import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../../../_generated/api";
import { countReads, report } from "../../../readCounter.vitest";
import { readTest, seedTodoist, TODOIST } from "../../../readFixture.vitest";
import { isMetadataTask } from "../../helpers/computedProperties";

// Production: 42 calls/day, 116.6 MB/day, so about 2.78 MB per call (usage API 2026-12-01..07; no log sample, no
// row count). triggerMetadataExtraction schedules it with no projectId after each sync; on an unchanged account every
// metadata row is already current, so the call reads the metadata tasks and their rows and writes nothing.
const CEILING = 50;
// The five metadata actions (priority, description, type, ensure, refresh) sync one metadata task, then call it with
// that task's projectId, so its row is stale and gets one patch. Harness v2 adds this case.
const PROJECT_CEILING = 4;

// convex-test stamps _creationTime from Date.now(), so a frozen clock keeps the byte counts identical across runs.
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 7, 12) }));
afterEach(() => vi.useRealTimers());

test("extractProjectMetadata billed reads for an unchanged full-account pass", async () => {
  const t = readTest();
  await t.run((ctx) => seedTodoist(ctx));
  const run = await countReads(() => t.mutation(internal.todoist.computed.mutations.extractProjectMetadata.extractProjectMetadata, {}));
  report("todoist/computed/mutations/extractProjectMetadata:extractProjectMetadata", { rows: TODOIST.items, errors: run.errors,
    work: run.result.processedProjects, queries: run.queries, examined: run.examined, gets: run.gets, patches: run.patches,
    examinedBytes: run.examinedBytes, docs: run.docs });
  expect(run.result).toEqual({ processedProjects: TODOIST.projects / TODOIST.metadataEvery, metadataTasksFound: TODOIST.projects / TODOIST.metadataEvery });
  expect(run.patches + run.writes).toBe(0);
  expect(run.errors).toBe(0);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 120_000);

test("extractProjectMetadata billed reads for one project after its metadata task synced", async () => {
  const t = readTest();
  const project_id = "prj00000000000000";
  await t.run(async (ctx) => {
    await seedTodoist(ctx);
    const task = await ctx.db.query("todoist_items").withIndex("by_todoist_id", (q) => q.eq("todoist_id", "itm00000000000000")).unique();
    await ctx.db.patch(task!._id, { priority: 4, sync_version: Date.now() });
  });
  const run = await countReads(() => t.mutation(internal.todoist.computed.mutations.extractProjectMetadata.extractProjectMetadata, { projectId: project_id }));
  report("todoist/computed/mutations/extractProjectMetadata:extractProjectMetadata#projectId", { rows: TODOIST.items, errors: run.errors,
    work: run.result.processedProjects, queries: run.queries, examined: run.examined, gets: run.gets, patches: run.patches,
    examinedBytes: run.examinedBytes, docs: run.docs });
  expect(run.result).toEqual({ processedProjects: 1, metadataTasksFound: 1 });
  expect(run.patches).toBe(1);
  expect(run.writes).toBe(0);
  expect(run.errors).toBe(0);
  const rows = await t.run((ctx) => ctx.db.query("todoist_project_metadata").withIndex("by_project", (q) => q.eq("project_id", project_id)).collect());
  expect(rows.map(({ _id, _creationTime, ...row }) => row)).toEqual([{ project_id, priority: 4, description: expect.any(String),
    source_task_id: "itm00000000000000", project_type: "area-of-responsibility", last_updated: Date.now(), sync_version: Date.now() }]);
  expect(run.docs).toBeLessThanOrEqual(PROJECT_CEILING);
}, 120_000);

test("extractProjectMetadata writes the same metadata rows", async () => {
  const t = readTest();
  await t.run(async (ctx) => {
    for (const todoist_id of ["A", "B", "C", "E", "G"]) {
      await ctx.db.insert("todoist_projects", { todoist_id, name: todoist_id, color: "blue", child_order: 0, is_deleted: false,
        is_archived: false, is_favorite: false, view_style: "list", sync_version: 1 });
    }
    const item = (todoist_id: string, project_id: string | undefined, content: string, over: Partial<{ labels: string[];
      checked: boolean; is_deleted: boolean; sync_version: number; priority: number; description: string }> = {}) =>
      ctx.db.insert("todoist_items", { todoist_id, content, ...(project_id ? { project_id } : {}), child_order: 0, priority: 1,
        labels: [], comment_count: 0, checked: false, is_deleted: false, added_at: "2026-12-01", user_id: "u", sync_version: 5,
        ...over, is_project_metadata: isMetadataTask({ content, labels: over.labels ?? [] }) });
    await item("a1", "A", "* checked first", { checked: true, priority: 3, description: "a1 wins the tie" });
    await item("a2", "A", "label only, unchecked", { labels: ["project-metadata"] });
    await item("b1", "B", "label only", { labels: ["project-metadata", "project-type"], sync_version: 10, priority: 4 });
    await item("b2", "B", "* older", { sync_version: 3 });
    await item("c1", "C", "* deleted", { is_deleted: true, sync_version: 99 });
    await item("c2", "C", "* live", { labels: ["area-of-responsibility"], sync_version: 2 });
    await item("d1", "D", "* orphan project");
    await item("e1", "E", "* already current", { sync_version: 2 });
    await item("n1", undefined, "* no project");
    await item("x1", "A", "regular task", { sync_version: 50 });
    await item("f1", "F", "* orphan project with a stale row", { sync_version: 50 });
    await item("g1", "G", "* unparseable version", { sync_version: NaN });
    await ctx.db.insert("todoist_project_metadata", { project_id: "B", priority: 1, last_updated: 1, sync_version: 1 });
    await ctx.db.insert("todoist_project_metadata", { project_id: "E", priority: 1, last_updated: 1, sync_version: 9e15 });
    await ctx.db.insert("todoist_project_metadata", { project_id: "F", priority: 1, last_updated: 1, sync_version: 1 });
    await ctx.db.insert("todoist_project_metadata", { project_id: "G", priority: 1, last_updated: 1, sync_version: 1 });
  });
  const extract = internal.todoist.computed.mutations.extractProjectMetadata.extractProjectMetadata;
  expect(await t.mutation(extract, { projectId: "C" })).toEqual({ processedProjects: 1, metadataTasksFound: 1 });
  expect(await t.mutation(extract, {})).toEqual({ processedProjects: 7, metadataTasksFound: 10 });
  const rows = await t.run((ctx) => ctx.db.query("todoist_project_metadata").collect());
  expect(rows.map(({ _id, _creationTime, ...row }) => row).sort((a, b) => a.project_id.localeCompare(b.project_id))).toMatchInlineSnapshot(`
    [
      {
        "description": "a1 wins the tie",
        "last_updated": 1796644800000,
        "priority": 3,
        "project_id": "A",
        "source_task_id": "a1",
        "sync_version": 1796644800000,
      },
      {
        "last_updated": 1796644800000,
        "priority": 4,
        "project_id": "B",
        "project_type": "project-type",
        "source_task_id": "b1",
        "sync_version": 1796644800000,
      },
      {
        "last_updated": 1796644800000,
        "priority": 1,
        "project_id": "C",
        "project_type": "area-of-responsibility",
        "source_task_id": "c2",
        "sync_version": 1796644800000,
      },
      {
        "last_updated": 1,
        "priority": 1,
        "project_id": "E",
        "sync_version": 9000000000000000,
      },
      {
        "last_updated": 1,
        "priority": 1,
        "project_id": "F",
        "sync_version": 1,
      },
      {
        "last_updated": 1,
        "priority": 1,
        "project_id": "G",
        "sync_version": 1,
      },
    ]
  `);
});
