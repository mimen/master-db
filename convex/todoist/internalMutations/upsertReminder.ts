import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";
import { syncReminderSchema } from "../types/syncApi";

export const upsertReminder = internalMutation({
  args: { reminder: syncReminderSchema },
  handler: () => retiredByReap22("todoist/internalMutations/upsertReminder:upsertReminder"),
});
