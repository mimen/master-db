import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const updateProjectType = action({
  args: {
    projectId: v.string(),
    projectType: v.union(
      v.literal("area-of-responsibility"),
      v.literal("project-type"),
      v.null()
    ),
  },
  handler: () => retiredByReap22("todoist/actions/updateProjectType:updateProjectType"),
});
