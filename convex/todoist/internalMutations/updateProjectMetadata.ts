import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const updateProjectMetadata = internalMutation({
  args: {
    metadataId: v.id("todoist_project_metadata"),
    updates: v.object({
      project_id: v.string(),
      priority: v.optional(v.union(v.number(), v.null())),
      scheduled_date: v.optional(v.union(v.string(), v.null())),
      description: v.optional(v.union(v.string(), v.null())),
      project_type: v.optional(v.union(
        v.literal("area-of-responsibility"),
        v.literal("project-type"),
        v.null()
      )),
      last_updated: v.number(),
      sync_version: v.number(),
    }),
  },
  handler: () => retiredByReap22("todoist/internalMutations/updateProjectMetadata:updateProjectMetadata"),
});
