import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const updateProjectMetadata = action({
  args: {
    projectId: v.string(), // Todoist project ID
    priority: v.optional(v.union(v.literal(1), v.literal(2), v.literal(3), v.literal(4))),
    scheduledDate: v.optional(v.string()), // ISO date string
    description: v.optional(v.string()),
    projectType: v.optional(v.union(
      v.literal("area-of-responsibility"),
      v.literal("project-type")
    )),
  },
  handler: () => retiredByReap22("todoist/actions/updateProjectMetadata:updateProjectMetadata"),
});

export const batchUpdateProjectMetadata = action({
  args: {
    updates: v.array(
      v.object({
        projectId: v.string(),
        priority: v.optional(v.union(v.literal(1), v.literal(2), v.literal(3), v.literal(4))),
        scheduledDate: v.optional(v.string()),
        description: v.optional(v.string()),
        projectType: v.optional(v.union(
          v.literal("area-of-responsibility"),
          v.literal("project-type")
        )),
      })
    ),
  },
  handler: () => retiredByReap22("todoist/actions/updateProjectMetadata:batchUpdateProjectMetadata"),
});

export const resetProjectMetadata = action({
  args: {
    projectId: v.string(),
  },
  handler: () => retiredByReap22("todoist/actions/updateProjectMetadata:resetProjectMetadata"),
});
