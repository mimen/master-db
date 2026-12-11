import { v } from "convex/values";

import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const updateProject = action({
  args: {
    projectId: v.string(),
    name: v.optional(v.string()),
    color: v.optional(v.string()),
    isFavorite: v.optional(v.boolean()),
    viewStyle: v.optional(v.union(v.literal("list"), v.literal("board"), v.literal("calendar"))),
  },
  handler: () => retiredByReap22("todoist/actions/updateProject:updateProject"),
});
