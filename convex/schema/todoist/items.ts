import { defineTable } from "convex/server";
import { v } from "convex/values";

// Due date schema matching Todoist Sync API structure
const dueSchema = v.object({
  date: v.string(),
  is_recurring: v.optional(v.boolean()),
  string: v.optional(v.string()),
  lang: v.optional(v.string()),
  datetime: v.optional(v.string()),
  timezone: v.optional(v.union(v.string(), v.null())),
});

// Deadline schema for non-recurring dates without time
const deadlineSchema = v.object({
  date: v.string(), // YYYY-MM-DD format
  lang: v.string(),
});

// Duration schema for task duration
const durationSchema = v.object({
  amount: v.number(),
  unit: v.string(), // "minute" or "day"
});

export const todoist_items = defineTable({
  todoist_id: v.string(),
  content: v.string(),
  description: v.optional(v.string()),
  project_id: v.optional(v.string()),
  section_id: v.optional(v.string()),
  parent_id: v.optional(v.string()),
  child_order: v.number(),
  priority: v.number(),
  due: v.optional(dueSchema),
  deadline: v.optional(deadlineSchema),
  duration: v.optional(durationSchema),
  labels: v.array(v.string()),
  assignee_id: v.optional(v.string()),
  assigner_id: v.optional(v.string()),
  responsible_uid: v.optional(v.string()),
  comment_count: v.number(),
  checked: v.boolean(), // false = unchecked, true = checked
  is_deleted: v.boolean(),
  added_at: v.string(),
  date_added: v.optional(v.string()),
  completed_at: v.optional(v.string()),
  date_completed: v.optional(v.string()),
  updated_at: v.optional(v.string()),
  user_id: v.string(),
  sync_version: v.number(),
  // Derived from labels and content by every writer (isMetadataTask), so metadata tasks can be read by index.
  is_project_metadata: v.optional(v.boolean()),
})
  .index("by_todoist_id", ["todoist_id"])
  .index("by_project", ["project_id"])
  .index("by_section", ["section_id"])
  .index("active_items", ["is_deleted", "checked"])
  .index("by_assignee", ["assignee_id"])
  .index("by_priority", ["priority", "is_deleted", "checked"])
  .index("active_by_project", ["project_id", "is_deleted", "checked"])
  .index("active_by_assignee", ["assignee_id", "is_deleted", "checked"])
  .index("project_metadata", ["is_project_metadata", "is_deleted", "project_id"]);