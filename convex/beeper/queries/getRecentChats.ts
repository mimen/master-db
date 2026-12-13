import { v } from "convex/values";

import { internalQuery } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";

export const getRecentChats = internalQuery({
  args: {
    network: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: () => retiredByReap35("beeper/queries/getRecentChats:getRecentChats"),
});
