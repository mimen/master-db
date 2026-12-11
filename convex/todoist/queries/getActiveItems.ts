import { v } from "convex/values";

import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getActiveItems = query({
  args: {
    projectId: v.optional(v.string()),
    limit: v.optional(v.number()),
    assigneeFilter: v.optional(
      v.union(
        v.literal('all'),
        v.literal('unassigned'),
        v.literal('assigned-to-me'),
        v.literal('assigned-to-others'),
        v.literal('not-assigned-to-others')
      )
    ),
    timeFilter: v.optional(v.union(
      v.literal('overdue'),
      v.literal('today'),
      v.literal('tomorrow'),
      v.literal('next7days'),
      v.literal('future'),
      v.literal('none'),
      v.literal('all')
    )),
    includeDeadlines: v.optional(v.boolean()),
    combineDueAndDeadline: v.optional(v.boolean()),
    now: v.optional(v.number()),
  },
  handler: () => retiredByReap22("todoist/queries/getActiveItems:getActiveItems"),
});
