import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const moveProject = action({
  args: {
    projectId: v.string(),
    parentId: v.optional(v.union(v.string(), v.null())), // null = move to root
    childOrder: v.number(),
  },
  handler: () => retiredByReap22("todoist/actions/moveProject:moveProject"),
});
