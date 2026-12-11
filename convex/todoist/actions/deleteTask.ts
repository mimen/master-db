import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const deleteTask = action({
  args: {
    taskId: v.string(),
  },
  handler: () => retiredByReap22("todoist/actions/deleteTask:deleteTask"),
});
