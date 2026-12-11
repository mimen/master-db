import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const refreshProjectMetadata = action({
  args: {
    projectId: v.optional(v.string()),
  },
  handler: () => retiredByReap22("todoist/actions/refreshProjectMetadata:refreshProjectMetadata"),
});
