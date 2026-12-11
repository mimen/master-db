import { v } from "convex/values";

import { internalAction } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const createRoutineTaskInTodoist = internalAction({
  args: {
    routineTaskId: v.id("routineTasks"),
  },
  handler: () => retiredByReap22("routines/internalActions/createRoutineTaskInTodoist:createRoutineTaskInTodoist"),
});
