import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";
import { ingestAccountSchema } from "../types/ingestApi";

export const upsertAccount = internalMutation({
  args: {
    account: ingestAccountSchema,
    mark_full_sync_started: v.optional(v.boolean()),
  },
  handler: () => retiredByReap35("beeper/internalMutations/upsertAccount:upsertAccount"),
});
