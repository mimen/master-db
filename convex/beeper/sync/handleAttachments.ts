import { httpAction } from "../../_generated/server";
import { retiredByReap35 } from "../../_lib/retired";

export const handleDiscover = httpAction(async () => retiredByReap35("beeper/sync/handleAttachments:handleDiscover"));

export const handleUploadUrl = httpAction(async () => retiredByReap35("beeper/sync/handleAttachments:handleUploadUrl"));

export const handleRecord = httpAction(async () => retiredByReap35("beeper/sync/handleAttachments:handleRecord"));
