import { v } from "convex/values";

import type { Id } from "../_generated/dataModel";
import { internalMutation } from "../_generated/server";

// REAP-37 Part C: drains the 498 orphan rows the retired `comma_triage_open` table left behind (the table is out of the
// schema, so only an untyped query reaches it). Allowlisted to that one table on purpose. Remove this file once a run
// reports `remaining: false`.
const TABLE = "comma_triage_open";
const DEFAULT_BATCH = 200;
const MAX_BATCH = 1000;

export const dropCommaTriageOpenBatch = internalMutation({
  args: { limit: v.optional(v.number()) },
  returns: v.object({ deleted: v.number(), remaining: v.boolean() }),
  handler: async (ctx, { limit }) => {
    const batchSize = Math.max(1, Math.min(Math.floor(limit ?? DEFAULT_BATCH), MAX_BATCH));
    const rows = (await ctx.db.query(TABLE as never).take(batchSize + 1)) as { _id: Id<never> }[];
    const batch = rows.slice(0, batchSize);
    for (const row of batch) await ctx.db.delete(row._id);
    return { deleted: batch.length, remaining: rows.length > batchSize };
  },
});
