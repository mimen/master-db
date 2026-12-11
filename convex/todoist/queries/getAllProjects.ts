import { v } from "convex/values";

import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getAllProjects = query({
  args: {
    limit: v.optional(v.number()),
  },
  handler: () => retiredByReap22("todoist/queries/getAllProjects:getAllProjects"),
});
