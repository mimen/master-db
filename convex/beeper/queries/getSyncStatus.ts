import { internalQuery } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";

export const getSyncStatus = internalQuery({
  handler: () => retiredByReap35("beeper/queries/getSyncStatus:getSyncStatus"),
});
