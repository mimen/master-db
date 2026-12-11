import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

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
  handler: () => retiredByReap22("todoist/internalMutations/updateItem:updateItem"),
});