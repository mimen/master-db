import { query } from "../../_generated/server";
import { retired } from "../../_lib/retired";

export const getRoutineTasks = query({ handler: retired });
