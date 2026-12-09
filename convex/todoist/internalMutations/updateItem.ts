import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { isMetadataTask } from "../helpers/computedProperties";

// Schema for partial updates to a Todoist item
const itemUpdateSchema = v.object({
  content: v.optional(v.string()),
  description: v.optional(v.string()),
  project_id: v.optional(v.string()),
  section_id: v.optional(v.union(v.string(), v.null())),
  parent_id: v.optional(v.union(v.string(), v.null())),
  priority: v.optional(v.number()),
  due: v.optional(v.union(
    v.null(),
    v.object({
      date: v.string(),
      is_recurring: v.optional(v.boolean()),
      string: v.optional(v.string()),
      datetime: v.optional(v.string()),
      timezone: v.optional(v.union(v.string(), v.null())),
    })
  )),
  deadline: v.optional(v.union(
    v.null(),
    v.object({
      date: v.string(),
      lang: v.string(),
    })
  )),
  labels: v.optional(v.array(v.string())),
  checked: v.optional(v.boolean()),
  is_deleted: v.optional(v.boolean()),
  completed_at: v.optional(v.union(v.string(), v.null())),
  updated_at: v.optional(v.string()),
  sync_version: v.optional(v.number()),
});

export const updateItem = internalMutation({
  args: {
    todoistId: v.string(),
    updates: itemUpdateSchema,
  },
  handler: async (ctx, { todoistId, updates }) => {
    const existing = await ctx.db
      .query("todoist_items")
      .withIndex("by_todoist_id", (q) => q.eq("todoist_id", todoistId))
      .first();

    if (!existing) {
      console.error(`Item not found: ${todoistId}`);
      return;
    }

    // Only these fields accept null, and a null clears the field: Convex's patch removes a field set to undefined.
    const { due, deadline, completed_at, section_id, parent_id, ...rest } = updates;
    const patch = {
      ...rest,
      ...(due !== undefined && { due: due ?? undefined }),
      ...(deadline !== undefined && { deadline: deadline ?? undefined }),
      ...(completed_at !== undefined && { completed_at: completed_at ?? undefined }),
      ...(section_id !== undefined && { section_id: section_id ?? undefined }),
      ...(parent_id !== undefined && { parent_id: parent_id ?? undefined }),
    };
    await ctx.db.patch(existing._id, { ...patch, is_project_metadata: isMetadataTask({ ...existing, ...patch }) });
  },
});