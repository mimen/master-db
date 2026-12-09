import { query } from "../../../_generated/server";
import { retired } from "../../../_lib/retired";

export const getScheduledProjects = query({ handler: retired });
