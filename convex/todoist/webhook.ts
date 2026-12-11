import { httpAction } from "../_generated/server";
import { retiredByReap22 } from "../_lib/retired";

export const handleTodoistWebhook = httpAction(async () => retiredByReap22("todoist/webhook:handleTodoistWebhook"));
