import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const undeferRoutine = internalMutation({
  args: {
    routineId: v.id("routines"),
  },
  handler: () => retiredByReap22("routines/internalMutations/undeferRoutine:undeferRoutine"),
});
