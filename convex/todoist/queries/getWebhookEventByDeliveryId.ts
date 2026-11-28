import { v } from "convex/values";

import { internalQuery } from "../../_generated/server";

/**
 * Find a handled or intentionally skipped webhook event for a delivery ID.
 * A failed attempt is ignored so Todoist's redelivery is processed.
 */
export const getWebhookEventByDeliveryId = internalQuery({
  args: {
    deliveryId: v.string(),
  },
  handler: async (ctx, { deliveryId }) => {
    const event = await ctx.db
      .query("todoist_webhook_events")
      .withIndex("by_delivery_id", (q) => q.eq("delivery_id", deliveryId))
      .filter((q) => q.neq(q.field("status"), "failed"))
      .first();

    return event;
  },
});
