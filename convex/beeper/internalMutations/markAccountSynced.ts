import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";

export const markAccountSynced = internalMutation({
  args: {
    account_id: v.string(),
    sync_type: v.union(v.literal("full"), v.literal("incremental")),
  },
  handler: () => retiredByReap35("beeper/internalMutations/markAccountSynced:markAccountSynced"),
});
