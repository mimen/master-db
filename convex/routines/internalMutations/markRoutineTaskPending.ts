import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const markRoutineTaskPending = internalMutation({
  args: {
    routineTaskId: v.id("routineTasks"),
  },
  handler: () => retiredByReap22("routines/internalMutations/markRoutineTaskPending:markRoutineTaskPending"),
});
