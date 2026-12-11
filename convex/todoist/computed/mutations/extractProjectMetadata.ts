import { v } from "convex/values";

import { internalMutation } from "../../../_generated/server";
import { retiredByReap22 } from "../../../_lib/retired";

export const extractProjectMetadata = internalMutation({
  args: {
    projectId: v.optional(v.string()), // If provided, only extract for this project
  },
  handler: () => retiredByReap22("todoist/computed/mutations/extractProjectMetadata:extractProjectMetadata"),
});
