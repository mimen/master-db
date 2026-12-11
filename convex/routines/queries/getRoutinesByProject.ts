import { v } from "convex/values";

import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getRoutinesByProject = query({
  args: {
    projectId: v.string(),
    includeDeferred: v.optional(v.boolean()), // Optional: include deferred routines
  },
  handler: () => retiredByReap22("routines/queries/getRoutinesByProject:getRoutinesByProject"),
});
