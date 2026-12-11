import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const ensureProjectMetadataTask = action({
  args: {
    projectId: v.string(),
  },
  handler: () => retiredByReap22("todoist/actions/ensureProjectMetadataTask:ensureProjectMetadataTask"),
});
