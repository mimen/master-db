import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const updateProjectName = action({
  args: {
    projectId: v.string(),
    name: v.string(),
  },
  handler: () => retiredByReap22("todoist/actions/updateProjectName:updateProjectName"),
});
