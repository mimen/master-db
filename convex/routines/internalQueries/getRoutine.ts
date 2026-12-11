import { v } from "convex/values";

import { internalQuery } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getRoutine = internalQuery({
  args: {
    routineId: v.id("routines"),
  },
  handler: () => retiredByReap22("routines/internalQueries/getRoutine:getRoutine"),
});
