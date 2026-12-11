import { internalMutation } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";
import { syncNoteSchema } from "../types/syncApi";

export const upsertNote = internalMutation({
  args: { note: syncNoteSchema },
  handler: () => retiredByReap22("todoist/internalMutations/upsertNote:upsertNote"),
});
