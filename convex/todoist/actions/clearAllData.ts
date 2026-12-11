import { action } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const clearAllData = action({
  args: {},
  handler: () => retiredByReap22("todoist/actions/clearAllData:clearAllData"),
});
