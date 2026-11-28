import { v } from "convex/values";

import { internalMutation } from "../../_generated/server";
import { syncLabelSchema } from "../types/syncApi";

export const upsertLabel = internalMutation({
  args: {
    label: syncLabelSchema,
    // When this snapshot was true (a webhook's triggered_at); defaults to now for API reads.
    version: v.optional(v.number()),
  },
  returns: v.boolean(),
  handler: async (ctx, { label, version }) => {
    const existing = await ctx.db
      .query("todoist_labels")
      .withIndex("by_todoist_id", (q) => q.eq("todoist_id", label.id))
      .first();

    const currentVersion = version ?? Date.now();

    const labelData = {
      todoist_id: label.id,
      name: label.name,
      color: label.color || "charcoal", // Default to charcoal if no color provided
      order: label.item_order || 0, // Changed from item_order to order
      is_deleted: Boolean(label.is_deleted), // Convert to boolean
      is_favorite: Boolean(label.is_favorite), // Convert to boolean
      sync_version: currentVersion,
    };

    if (existing && existing.sync_version > labelData.sync_version) return false;
    if (existing) await ctx.db.patch(existing._id, labelData);
    else await ctx.db.insert("todoist_labels", labelData);
    return true;
  },
});