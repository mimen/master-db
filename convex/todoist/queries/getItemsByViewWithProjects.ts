import { v } from "convex/values";

import { Doc } from "../../_generated/dataModel";
import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

const timeRangeValidator = v.union(
  v.literal("overdue"),
  v.literal("today"),
  v.literal("upcoming"),
  v.literal("no-date")
);

const routineTaskFilterValidator = v.union(
  v.literal("overdue"),
  v.literal("morning"),
  v.literal("night"),
  v.literal("todays"),
  v.literal("get-ahead")
);

const listQueryValidator = v.union(
  v.object({
    type: v.literal("inbox"),
    view: v.string(),
    inboxProjectId: v.optional(v.string()),
    timezoneOffsetMinutes: v.optional(v.number()),
  }),
  v.object({
    type: v.literal("time"),
    view: v.string(),
    range: timeRangeValidator,
    timezoneOffsetMinutes: v.optional(v.number()),
  }),
  v.object({
    type: v.literal("project"),
    view: v.string(),
    projectId: v.string(),
    timezoneOffsetMinutes: v.optional(v.number()),
  }),
  v.object({
    type: v.literal("priority"),
    view: v.string(),
    priority: v.union(v.literal(1), v.literal(2), v.literal(3), v.literal(4)),
    timezoneOffsetMinutes: v.optional(v.number()),
  }),
  v.object({
    type: v.literal("label"),
    view: v.string(),
    label: v.string(),
    timezoneOffsetMinutes: v.optional(v.number()),
  }),
  v.object({
    type: v.literal("routine-tasks"),
    view: v.string(),
    filter: routineTaskFilterValidator,
    timezoneOffsetMinutes: v.optional(v.number()),
  })
);

export type TodoistItemWithProject = Doc<"todoist_items"> & {
  project?: {
    todoist_id: string;
    name: string;
    color: string;
  } | null;
};

export const getItemsByViewWithProjects = query({
  args: {
    list: listQueryValidator,
    now: v.optional(v.number()),
  },
  handler: () => retiredByReap22("todoist/queries/getItemsByViewWithProjects:getItemsByViewWithProjects"),
});
