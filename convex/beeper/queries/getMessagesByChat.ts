import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";

import { internalQuery } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";

export const getMessagesByChat = internalQuery({
  args: {
    chat_id: v.string(),
    paginationOpts: paginationOptsValidator,
  },
  handler: () => retiredByReap35("beeper/queries/getMessagesByChat:getMessagesByChat"),
});
