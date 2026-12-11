import { internalAction } from "../_generated/server";
import { retiredByReap22 } from "../_lib/retired";

export const dailyRoutineGeneration = internalAction({ handler: () => retiredByReap22("routines/crons:dailyRoutineGeneration") });
