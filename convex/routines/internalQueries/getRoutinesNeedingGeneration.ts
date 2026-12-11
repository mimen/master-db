import { v } from "convex/values";

import { internalQuery } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getRoutinesNeedingGeneration = internalQuery({
  args: { now: v.number() },
  handler: () => retiredByReap22("routines/internalQueries/getRoutinesNeedingGeneration:getRoutinesNeedingGeneration"),
});
