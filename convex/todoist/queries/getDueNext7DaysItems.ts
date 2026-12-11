import { v } from "convex/values";

import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getDueNext7DaysItems = query({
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
    timezoneOffsetMinutes: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: () => retiredByReap22("todoist/queries/getDueNext7DaysItems:getDueNext7DaysItems"),
});
