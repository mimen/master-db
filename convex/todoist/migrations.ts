import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";

import { internalAction, internalMutation } from "../_generated/server";

import { isMetadataTask } from "./helpers/computedProperties";

/**
 * The metadata-marker backfill: stamps `is_project_metadata` on every todoist_items row written before the writers
 * derived it. Idempotent and paged; a row already carrying the right value is left alone. Run the dry run first:
 *
 *   bunx convex run todoist/migrations:runMetadataMarkerBackfill '{"dryRun":true}'
 *   bunx convex run todoist/migrations:runMetadataMarkerBackfill '{"dryRun":false}'
 *
 * Once a real run reports zero changes, the field can be required and extractProjectMetadata can read by index.
 */
const pageResult = v.object({ scanned: v.number(), changed: v.number(), cursor: v.string(), isDone: v.boolean() });

export const backfillMetadataMarkerPage = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), limit: v.optional(v.number()), dryRun: v.boolean() },
  returns: pageResult,
  handler: async (ctx, { cursor, limit, dryRun }) => {
    const page = await ctx.db.query("todoist_items").paginate({ cursor, numItems: Math.min(limit ?? 200, 500) });
    let changed = 0;
    for (const row of page.page) {
      const is_project_metadata = isMetadataTask(row);
      if (row.is_project_metadata === is_project_metadata) continue;
      changed++;
      if (!dryRun) await ctx.db.patch(row._id, { is_project_metadata });
    }
    return { scanned: page.page.length, changed, cursor: page.continueCursor, isDone: page.isDone };
  },
});

const pageRef = makeFunctionReference<"mutation", { cursor: string | null; limit?: number; dryRun: boolean }, {
  scanned: number; changed: number; cursor: string; isDone: boolean;
}>("todoist/migrations:backfillMetadataMarkerPage");

/** Runs every page and reports what changed, or with dryRun what would. */
export const runMetadataMarkerBackfill = internalAction({
  args: { dryRun: v.boolean(), limit: v.optional(v.number()) },
  returns: v.object({ scanned: v.number(), changed: v.number() }),
  handler: async (ctx, { dryRun, limit }) => {
    const totals = { scanned: 0, changed: 0 };
    let cursor: string | null = null;
    for (;;) {
      const page: { scanned: number; changed: number; cursor: string; isDone: boolean } =
        await ctx.runMutation(pageRef, { cursor, limit, dryRun });
      totals.scanned += page.scanned;
      totals.changed += page.changed;
      if (page.isDone) return totals;
      cursor = page.cursor;
    }
  },
});
