import { internalAction } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const runInitialSync = internalAction({ handler: () => retiredByReap22("todoist/sync/runInitialSync:runInitialSync") });
