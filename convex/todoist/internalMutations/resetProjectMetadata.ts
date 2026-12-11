import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const resetProjectMetadata = internalMutation({
  args: {
    metadataId: v.id("todoist_project_metadata"),
    projectId: v.string(),
  },
  handler: () => retiredByReap22("todoist/internalMutations/resetProjectMetadata:resetProjectMetadata"),
});
