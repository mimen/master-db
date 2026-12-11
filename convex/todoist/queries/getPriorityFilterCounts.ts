import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getPriorityFilterCounts = query({
  args: {},
  handler: () => retiredByReap22("todoist/queries/getPriorityFilterCounts:getPriorityFilterCounts"),
});
