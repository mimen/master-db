import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";
import { ingestMessageSchema } from "../types/ingestApi";

export const upsertMessages = internalMutation({
  args: {
    chat_id: v.string(),
    messages: v.array(ingestMessageSchema),
  },
  handler: () => retiredByReap35("beeper/internalMutations/upsertMessages:upsertMessages"),
});
