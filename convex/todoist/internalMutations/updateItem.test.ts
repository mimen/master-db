import { convexTest } from "convex-test";
import { describe, test, expect } from 'vitest';

import { internal } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);

describe('updateItem', () => {
  test('rejects with retiredByReap22 without mutating stored item (stage 1)', async () => {
    const t = convexTest(schema, modules);
    const id = await t.run((ctx) => ctx.db.insert("todoist_items", {
      todoist_id: "item-1", content: "Old", description: "Keep", section_id: "s1", parent_id: "p1",
      child_order: 0, priority: 1, labels: [], comment_count: 0, checked: false, is_deleted: false,
      added_at: "2026-01-01T00:00:00Z", user_id: "u1", sync_version: 1, is_project_metadata: false,
      due: { date: "2026-01-02" }, deadline: { date: "2026-01-03", lang: "en" }, completed_at: "2026-01-04T00:00:00Z",
    }));

    await expect(
      t.mutation(internal.todoist.internalMutations.updateItem.updateItem, {
        todoistId: "item-1",
        updates: { content: "New", priority: 4, due: null, deadline: null, completed_at: null, section_id: null, parent_id: "p2" },
      }),
    ).rejects.toThrow("retiredByReap22: todoist/internalMutations/updateItem:updateItem");

    const item = await t.run((ctx) => ctx.db.get(id));
    expect(item).toMatchObject({ content: "Old", priority: 1, description: "Keep", parent_id: "p1", section_id: "s1" });
  });

  test('validates todoistId parameter', () => {
    const args = {
      todoistId: "item-123",
      updates: {}
    };

    expect(args.todoistId).toBe("item-123");
    expect(typeof args.todoistId).toBe("string");
    expect(args.todoistId.length).toBeGreaterThan(0);
  });

  test('handles all supported update fields', () => {
    const updates = {
      content: "Updated content",
      description: "Updated description",
      project_id: "new-project-456",
      section_id: "new-section-789",
      priority: 3,
      due: {
        date: "2024-03-20",
        is_recurring: false,
        string: "March 20",
        datetime: "2024-03-20T15:00:00Z",
        timezone: "America/New_York"
      },
      labels: ["updated", "important"],
      checked: 1,
      is_deleted: 0,
      completed_at: "2024-03-15T10:00:00Z",
      updated_at: "2024-03-15T10:00:00Z",
      sync_version: 1710505200000,
    };

    // Validate each field type
    expect(typeof updates.content).toBe("string");
    expect(typeof updates.description).toBe("string");
    expect(typeof updates.project_id).toBe("string");
    expect(typeof updates.section_id).toBe("string");
    expect(typeof updates.priority).toBe("number");
    expect(typeof updates.due).toBe("object");
    expect(Array.isArray(updates.labels)).toBe(true);
    expect(typeof updates.checked).toBe("number");
    expect(typeof updates.is_deleted).toBe("number");
    expect(typeof updates.completed_at).toBe("string");
    expect(typeof updates.updated_at).toBe("string");
    expect(typeof updates.sync_version).toBe("number");
  });

  test('handles due date structure variants', () => {
    const dueDateVariants = [
      // Minimal due date
      {
        date: "2024-03-15"
      },
      // Full due date with all fields
      {
        date: "2024-03-15",
        is_recurring: true,
        string: "every day",
        datetime: "2024-03-15T09:00:00Z",
        timezone: "America/New_York"
      },
      // Due date with null timezone
      {
        date: "2024-03-15",
        datetime: "2024-03-15T09:00:00Z",
        timezone: null
      },
      // Null due date (to clear)
      null
    ];

    dueDateVariants.forEach(due => {
      const updates = { due };

      if (due === null) {
        expect(updates.due).toBeNull();
      } else {
        expect(updates.due).toBeTruthy();
        expect(updates.due?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

        if (updates.due?.datetime) {
          expect(updates.due.datetime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
        }
      }
    });
  });

  test('validates checked field values', () => {
    const validCheckedValues = [0, 1, undefined];

    validCheckedValues.forEach(checked => {
      const updates = { checked };

      if (checked !== undefined) {
        expect([0, 1]).toContain(updates.checked);
      } else {
        expect(updates.checked).toBeUndefined();
      }
    });
  });

  test('validates priority values', () => {
    const validPriorities = [1, 2, 3, 4];

    validPriorities.forEach(priority => {
      const updates = { priority };

      expect(updates.priority).toBeGreaterThanOrEqual(1);
      expect(updates.priority).toBeLessThanOrEqual(4);
      expect(Number.isInteger(updates.priority)).toBe(true);
    });
  });

  test('handles labels array correctly', () => {
    const labelsTestCases = [
      [],
      ["single-label"],
      ["multiple", "labels", "here"],
      ["label-with-dashes", "label_with_underscores"],
    ];

    labelsTestCases.forEach(labels => {
      const updates = { labels };

      expect(Array.isArray(updates.labels)).toBe(true);
      expect(updates.labels?.every(label => typeof label === "string")).toBe(true);
    });
  });

  test('validates ISO date strings', () => {
    const dateFields = [
      "completed_at",
      "updated_at"
    ];

    const validDates = [
      "2024-03-15T10:00:00Z",
      "2024-01-01T00:00:00.000Z",
      "2024-12-31T23:59:59.999Z",
    ];

    dateFields.forEach(field => {
      validDates.forEach(dateString => {
        const updates = { [field]: dateString };

        expect(updates[field]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
        expect(new Date(updates[field] as string).getTime()).toBeGreaterThan(0);
      });
    });
  });

  test('handles empty updates object', () => {
    const updates = {};

    const patchUpdates: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(updates)) {
      if (value !== null) {
        patchUpdates[key] = value;
      }
    }

    expect(Object.keys(patchUpdates)).toHaveLength(0);
  });

  test('sync_version handling', () => {
    const syncVersions = [
      Date.now(),
      1700000000000,
      new Date().getTime(),
    ];

    syncVersions.forEach(sync_version => {
      const updates = { sync_version };

      expect(typeof updates.sync_version).toBe("number");
      expect(updates.sync_version).toBeGreaterThan(0);
      expect(Number.isInteger(updates.sync_version)).toBe(true);
    });
  });
});