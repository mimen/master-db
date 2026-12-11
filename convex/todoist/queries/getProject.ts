import { v } from "convex/values";

import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getProject = query({
  args: {
    projectId: v.string(),
  },
  handler: () => retiredByReap22("todoist/queries/getProject:getProject"),
});
