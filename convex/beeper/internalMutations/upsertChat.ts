import { internalMutation } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";
import { ingestChatSchema } from "../types/ingestApi";

export const upsertChat = internalMutation({
  args: {
    chat: ingestChatSchema,
  },
  handler: () => retiredByReap35("beeper/internalMutations/upsertChat:upsertChat"),
});
