import { v } from "convex/values";

import { internalQuery } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getItemByTodoistId = internalQuery({
  args: {
    todoistId: v.string(),
  },
  handler: () => retiredByReap22("todoist/queries/getItemByTodoistId:getItemByTodoistId"),
});
