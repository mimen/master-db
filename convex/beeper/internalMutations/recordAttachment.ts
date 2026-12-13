import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";

export const recordAttachment = internalMutation({
  args: {
    mxc_id: v.string(),
    convex_storage_id: v.string(),
    network: v.string(),
    mime_type: v.optional(v.string()),
    file_name: v.optional(v.string()),
    file_size: v.optional(v.number()),
    width: v.optional(v.number()),
    height: v.optional(v.number()),
    duration_ms: v.optional(v.number()),
  },
  handler: () => retiredByReap35("beeper/internalMutations/recordAttachment:recordAttachment"),
});
