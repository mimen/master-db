import { internalMutation } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";

export const generateUploadUrl = internalMutation({
  handler: () => retiredByReap35("beeper/internalMutations/generateUploadUrl:generateUploadUrl"),
});
