import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const generateTasksForRoutine = internalMutation({
  args: {
    routineId: v.id("routines"),
  },
  handler: () => retiredByReap22("routines/internalMutations/generateTasksForRoutine:generateTasksForRoutine"),
});
