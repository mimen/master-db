import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const moveTask = action({
  args: {
    todoistId: v.string(),
    projectId: v.optional(v.string()),
    sectionId: v.optional(v.string()),
    parentId: v.optional(v.string()),
  },
  handler: () => retiredByReap22("todoist/actions/moveTask:moveTask"),
});
