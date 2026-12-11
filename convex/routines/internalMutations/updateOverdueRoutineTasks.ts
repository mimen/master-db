import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const updateOverdueRoutineTasks = internalMutation({
  args: {},
  handler: () => retiredByReap22("routines/internalMutations/updateOverdueRoutineTasks:updateOverdueRoutineTasks"),
});
