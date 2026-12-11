import { v } from "convex/values";

import { internalQuery } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getFilteredActiveItems = internalQuery({
  args: {
    projectId: v.optional(v.string()),
    assigneeFilter: v.optional(
      v.union(
        v.literal('all'),
        v.literal('unassigned'),
        v.literal('assigned-to-me'),
        v.literal('assigned-to-others'),
        v.literal('not-assigned-to-others')
      )
    ),
    currentUserId: v.optional(v.string()),
    priority: v.optional(v.number()),
    label: v.optional(v.string()),
    limit: v.optional(v.number()),
    includeCompleted: v.optional(v.boolean()),
    includeStarPrefix: v.optional(v.boolean()),
  },
  handler: () => retiredByReap22("todoist/internalQueries/getFilteredActiveItems:getFilteredActiveItems"),
});
