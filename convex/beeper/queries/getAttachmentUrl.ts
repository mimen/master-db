import { v } from "convex/values";

import { internalQuery } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";

export const getAttachmentUrl = internalQuery({
  args: { mxc_id: v.string() },
  handler: () => retiredByReap35("beeper/queries/getAttachmentUrl:getAttachmentUrl"),
});
