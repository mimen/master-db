import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const updateSyncToken = internalMutation({
  args: { token: v.string() },
  handler: () => retiredByReap22("todoist/internalMutations/updateSyncToken:updateSyncToken"),
});
