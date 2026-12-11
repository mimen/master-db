import { v } from "convex/values";

import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getProjectsByPriority = query({
  args: {
    priorityLevel: v.number(), // 4 = P1, 3 = P2, 2 = P3, 1 = P4
  },
  handler: () => retiredByReap22("todoist/queries/getProjectsByPriority:getProjectsByPriority"),
});
