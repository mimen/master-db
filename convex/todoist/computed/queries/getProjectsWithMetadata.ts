import { v } from "convex/values";

import { query } from "../../../_generated/server";
import { retiredByReap22 } from "../../../_lib/retired";

export const getProjectsWithMetadata = query({
  args: {
    includeDeleted: v.optional(v.boolean()),
  },
  handler: () => retiredByReap22("todoist/computed/queries/getProjectsWithMetadata:getProjectsWithMetadata"),
});
