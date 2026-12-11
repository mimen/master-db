import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const clearAllData = internalMutation({
  args: {},
  handler: () => retiredByReap22("todoist/internalMutations/clearAllData:clearAllData"),
});
