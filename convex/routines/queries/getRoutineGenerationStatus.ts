import { v } from "convex/values";

import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getRoutineGenerationStatus = query({
  args: { now: v.optional(v.number()) },
  handler: () => retiredByReap22("routines/queries/getRoutineGenerationStatus:getRoutineGenerationStatus"),
});
