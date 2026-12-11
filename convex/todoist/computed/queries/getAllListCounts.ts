import { v } from "convex/values";

import { query } from "../../../_generated/server";
import { retiredByReap22 } from "../../../_lib/retired";

export const getAllListCounts = query({
  args: {
    timezoneOffsetMinutes: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: () => retiredByReap22("todoist/computed/queries/getAllListCounts:getAllListCounts"),
});
