import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";
import { syncLabelSchema } from "../types/syncApi";

export const upsertLabel = internalMutation({
  args: {
    label: syncLabelSchema,
    // When this snapshot was true (a webhook's triggered_at); defaults to now for API reads.
    version: v.optional(v.number()),
  },
  returns: v.boolean(),
  handler: () => retiredByReap22("todoist/internalMutations/upsertLabel:upsertLabel"),
});
