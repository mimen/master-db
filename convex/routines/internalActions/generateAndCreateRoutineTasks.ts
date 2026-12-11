import { v } from "convex/values";

import { internalAction } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const generateAndCreateRoutineTasks = internalAction({
  args: {
    routineId: v.id("routines"),
  },
  handler: () => retiredByReap22("routines/internalActions/generateAndCreateRoutineTasks:generateAndCreateRoutineTasks"),
});
