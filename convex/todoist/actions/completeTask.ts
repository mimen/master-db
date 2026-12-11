import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const completeTask = action({
  args: {
    todoistId: v.string(),
  },
  handler: () => retiredByReap22("todoist/actions/completeTask:completeTask"),
});
