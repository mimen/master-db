import { v } from "convex/values";

import { internalQuery } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";

export const searchMessages = internalQuery({
  args: {
    query: v.string(),
    network: v.optional(v.string()),
    chat_id: v.optional(v.string()),
    sender_id: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: () => retiredByReap35("beeper/queries/searchMessages:searchMessages"),
});
