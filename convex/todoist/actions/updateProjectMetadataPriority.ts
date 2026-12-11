import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const updateProjectMetadataPriority = action({
  args: {
    projectId: v.string(),
    priority: v.union(v.literal(1), v.literal(2), v.literal(3), v.literal(4)),
  },
  handler: () => retiredByReap22("todoist/actions/updateProjectMetadataPriority:updateProjectMetadataPriority"),
});
