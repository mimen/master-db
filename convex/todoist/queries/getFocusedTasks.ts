import { query } from "../../_generated/server";
import { retired } from "../../_lib/retired";

export const getFocusedTasks = query({ handler: retired });
