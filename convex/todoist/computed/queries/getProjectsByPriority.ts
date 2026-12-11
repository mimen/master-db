import { v } from "convex/values";

import { query } from "../../../_generated/server";
import { retiredByReap22 } from "../../../_lib/retired";

export const getProjectsByPriority = query({
  args: {
    priority: v.number(), // 1-4
    includeStats: v.optional(v.boolean()),
  },
  handler: () => retiredByReap22("todoist/computed/queries/getProjectsByPriority:getProjectsByPriority"),
});
