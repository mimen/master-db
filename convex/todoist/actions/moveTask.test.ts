import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);

describe("moveTask (REAP-22 stage 1)", () => {
  test("rejects with retiredByReap22 without mutating stored tasks", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) =>
      ctx.db.insert("todoist_items", {
        todoist_id: "task-1",
        content: "Task",
        project_id: "project-a",
        section_id: "section-a",
        parent_id: "parent-a",
        child_order: 0,
        priority: 1,
        labels: [],
        comment_count: 0,
        checked: false,
        is_deleted: false,
        added_at: "2026-01-01T00:00:00Z",
        user_id: "user",
        sync_version: 1,
        is_project_metadata: false,
      }),
    );

    await expect(
      t.action(api.todoist.actions.moveTask.moveTask, { todoistId: "task-1", projectId: "project-b" }),
    ).rejects.toThrow("retiredByReap22: todoist/actions/moveTask:moveTask");

    const row = await t.run((ctx) =>
      ctx.db.query("todoist_items").withIndex("by_todoist_id", (q) => q.eq("todoist_id", "task-1")).unique(),
    );
    expect(row).toMatchObject({ project_id: "project-a", section_id: "section-a", parent_id: "parent-a" });
  });
});
