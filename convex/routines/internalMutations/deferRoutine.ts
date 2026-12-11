import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const deferRoutine = internalMutation({
  args: {
    routineId: v.id("routines"),
  },
  handler: () => retiredByReap22("routines/internalMutations/deferRoutine:deferRoutine"),
});
