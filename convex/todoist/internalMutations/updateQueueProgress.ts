import { internalMutation } from "../../_generated/server";
import { retired } from "../../_lib/retired";

export const updateQueueProgress = internalMutation({ handler: retired });
