import { v } from "convex/values";

import { internalQuery, query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getRoutineTaskByTodoistId = internalQuery({
  args: { todoistTaskId: v.string() },
  handler: () => retiredByReap22("routines/queries/getRoutineTaskByTodoistId:getRoutineTaskByTodoistId"),
});

export const getRoutineTaskByTodoistIdPublic = query({
  args: { todoistTaskId: v.string() },
  handler: () => retiredByReap22("routines/queries/getRoutineTaskByTodoistId:getRoutineTaskByTodoistIdPublic"),
});
