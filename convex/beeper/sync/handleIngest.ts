import { httpAction } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";

export const handleIngest = httpAction(async () => retiredByReap35("beeper/sync/handleIngest:handleIngest"));
