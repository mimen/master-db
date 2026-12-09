import { query } from "../../_generated/server";
import { retired } from "../../_lib/retired";

export const getProjectTaskCounts = query({ handler: retired });
