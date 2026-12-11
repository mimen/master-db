import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getLabelFilterCounts = query({
  args: {},
  handler: () => retiredByReap22("todoist/queries/getLabelFilterCounts:getLabelFilterCounts"),
});
