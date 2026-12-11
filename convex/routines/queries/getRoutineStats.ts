import { v } from "convex/values";

import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getRoutineStats = query({
  args: {
    routineId: v.id("routines"),
    now: v.optional(v.number()),
  },
  handler: () => retiredByReap22("routines/queries/getRoutineStats:getRoutineStats"),
});
