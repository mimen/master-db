import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const linkRoutineTask = internalMutation({
  args: {
    routineTaskId: v.id("routineTasks"),
    todoistTaskId: v.string(),
  },
  handler: () => retiredByReap22("routines/internalMutations/linkRoutineTask:linkRoutineTask"),
});
