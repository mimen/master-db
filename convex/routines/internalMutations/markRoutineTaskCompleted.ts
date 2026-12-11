import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const markRoutineTaskCompleted = internalMutation({
  args: {
    routineTaskId: v.id("routineTasks"),
    completedDate: v.number(),
  },
  handler: () => retiredByReap22("routines/internalMutations/markRoutineTaskCompleted:markRoutineTaskCompleted"),
});
