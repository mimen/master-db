import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";
import { Duration } from "../types/duration";
import { Frequency } from "../types/frequency";

export const updateRoutine = internalMutation({
  args: {
    routineId: v.id("routines"),
    name: v.optional(v.string()),
    description: v.optional(v.string()),
    category: v.optional(v.string()),
    frequency: v.optional(
      v.union(
        v.literal(Frequency.Daily),
        v.literal(Frequency.TwiceAWeek),
        v.literal(Frequency.Weekly),
        v.literal(Frequency.EveryOtherWeek),
        v.literal(Frequency.Monthly),
        v.literal(Frequency.EveryOtherMonth),
        v.literal(Frequency.Quarterly),
        v.literal(Frequency.TwiceAYear),
        v.literal(Frequency.Yearly),
        v.literal(Frequency.EveryOtherYear)
      )
    ),
    duration: v.optional(
      v.union(
        v.literal(Duration.FiveMin),
        v.literal(Duration.FifteenMin),
        v.literal(Duration.ThirtyMin),
        v.literal(Duration.FortyFiveMin),
        v.literal(Duration.OneHour),
        v.literal(Duration.TwoHours),
        v.literal(Duration.ThreeHours),
        v.literal(Duration.FourHours)
      )
    ),
    timeOfDay: v.optional(
      v.union(
        v.null(),
        v.literal("Morning"),
        v.literal("Day"),
        v.literal("Evening"),
        v.literal("Night")
      )
    ),
    idealDay: v.optional(v.union(v.null(), v.number())), // 0-6 for Sunday-Saturday, null to clear
    todoistProjectId: v.optional(v.string()),
    todoistLabels: v.optional(v.array(v.string())),
    priority: v.optional(v.number()), // 1-4
  },
  handler: () => retiredByReap22("routines/internalMutations/updateRoutine:updateRoutine"),
});
