import { v } from "convex/values";

import { internalQuery } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";

export const discoverAttachments = internalQuery({
  args: {
    mxc_ids: v.array(v.string()),
  },
  handler: () => retiredByReap35("beeper/queries/discoverAttachments:discoverAttachments"),
});
