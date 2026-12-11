import { query } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getLabels = query({ handler: () => retiredByReap22("todoist/queries/getLabels:getLabels") });
