import { v } from "convex/values";

import { query } from "../_generated/server";
import { assertAllowed } from "../_lib/authed";

import { messageView, messageWindowRows } from "./views";

export const messageWindow = query({
  args: {
    conversationId: v.string(),
    before: v.optional(v.number()),
    after: v.optional(v.number()),
    around: v.optional(v.number()),
  },
  returns: v.array(messageView),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    return await messageWindowRows(ctx, args);
  },
});
