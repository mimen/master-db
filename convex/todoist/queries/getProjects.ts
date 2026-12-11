import { v } from "convex/values";

import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getProjects = query({ handler: () => retiredByReap22("todoist/queries/getProjects:getProjects") });

export const getProjectByTodoistId = query({
  args: {
    todoistId: v.string(),
  },
  handler: () => retiredByReap22("todoist/queries/getProjects:getProjectByTodoistId"),
});
