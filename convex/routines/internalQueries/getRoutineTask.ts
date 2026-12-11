import { v } from "convex/values";

import { internalQuery } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getRoutineTask = internalQuery({
  args: {
    routineTaskId: v.id("routineTasks"),
  },
  handler: () => retiredByReap22("routines/internalQueries/getRoutineTask:getRoutineTask"),
});
