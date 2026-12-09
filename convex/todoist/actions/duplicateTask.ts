import { action } from "../../_generated/server";
import { retired } from "../../_lib/retired";

export const duplicateTask = action({ handler: retired });
