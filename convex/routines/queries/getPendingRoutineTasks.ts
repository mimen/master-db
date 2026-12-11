import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getPendingRoutineTasks = query({ handler: () => retiredByReap22("routines/queries/getPendingRoutineTasks:getPendingRoutineTasks") });
