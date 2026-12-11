import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";
import { syncProjectSchema } from "../types/syncApi";

export const upsertProject = internalMutation({
  args: {
    project: syncProjectSchema,
    // When this snapshot was true (a webhook's triggered_at); defaults to now for API reads.
    version: v.optional(v.number()),
  },
  returns: v.boolean(),
  handler: () => retiredByReap22("todoist/internalMutations/upsertProject:upsertProject"),
});
