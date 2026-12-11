import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const archiveProject = action({
  args: {
    projectId: v.string(),
  },
  handler: () => retiredByReap22("todoist/actions/archiveProject:archiveProject"),
});
