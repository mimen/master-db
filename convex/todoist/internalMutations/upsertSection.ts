import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";
import { syncSectionSchema } from "../types/syncApi";

export const upsertSection = internalMutation({
  args: { section: syncSectionSchema },
  handler: () => retiredByReap22("todoist/internalMutations/upsertSection:upsertSection"),
});
