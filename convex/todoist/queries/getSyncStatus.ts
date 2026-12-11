import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getSyncStatus = query({ handler: () => retiredByReap22("todoist/queries/getSyncStatus:getSyncStatus") });
