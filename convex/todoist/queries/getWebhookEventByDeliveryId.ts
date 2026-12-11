import { v } from "convex/values";

import { internalQuery } from "../../_generated/server";
import { retiredByReap22 } from "../../_lib/retired";

export const getWebhookEventByDeliveryId = internalQuery({
  args: {
    deliveryId: v.string(),
  },
  handler: () => retiredByReap22("todoist/queries/getWebhookEventByDeliveryId:getWebhookEventByDeliveryId"),
});
