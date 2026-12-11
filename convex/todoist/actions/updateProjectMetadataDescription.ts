import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const updateProjectMetadataDescription = action({
  args: {
    projectId: v.string(),
    description: v.string(),
  },
  handler: () => retiredByReap22("todoist/actions/updateProjectMetadataDescription:updateProjectMetadataDescription"),
});
