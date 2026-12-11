import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const skipRoutineTask = action({
  args: {
    routineTaskId: v.id("routineTasks"),
  },
  handler: () => retiredByReap22("routines/actions/skipRoutineTask:skipRoutineTask"),
});
