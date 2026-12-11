import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";
import { syncItemSchema } from "../types/syncApi";

export const upsertItem = internalMutation({
  args: {
    item: syncItemSchema,
    force: v.optional(v.boolean()),
    // When this snapshot was true, used only if the item has no updated_at.
    version: v.optional(v.number()),
  },
  returns: v.boolean(),
  handler: () => retiredByReap22("todoist/internalMutations/upsertItem:upsertItem"),
});
