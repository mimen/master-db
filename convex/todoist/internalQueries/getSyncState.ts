import { internalQuery } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getSyncState = internalQuery({ handler: () => retiredByReap22("todoist/internalQueries/getSyncState:getSyncState") });
