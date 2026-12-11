import { v } from "convex/values";

import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getRoutinesByView = query({
  args: {
    list: v.object({
      type: v.literal("routines"),
      view: v.string(),
    }),
  },
  handler: () => retiredByReap22("routines/queries/getRoutinesByView:getRoutinesByView"),
});
