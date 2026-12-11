import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const updateTask = action({
  args: {
    todoistId: v.string(),
    content: v.optional(v.string()),
    priority: v.optional(v.number()),
    dueString: v.optional(v.string()),
    dueDate: v.optional(v.string()),
    dueDatetime: v.optional(v.string()),
    labels: v.optional(v.array(v.string())),
    description: v.optional(v.string()),
    deadlineDate: v.optional(v.union(v.string(), v.null())),
    deadlineLang: v.optional(v.union(v.string(), v.null())),
  },
  handler: () => retiredByReap22("todoist/actions/updateTask:updateTask"),
});
