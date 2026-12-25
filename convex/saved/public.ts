import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v } from "convex/values";

import type { Doc } from "../_generated/dataModel";
import { query, type QueryCtx } from "../_generated/server";
import { assertAllowed, authedMutation } from "../_lib/authed";
import { saved_items, savedMedia, savedStatus } from "../schema/saved/items";

const savedItemView = v.object({
  _id: v.id("saved_items"),
  _creationTime: v.number(),
  ...saved_items.validator.omit("media").fields,
  media: v.array(savedMedia.extend({ src: v.string() })),
});

async function withMediaUrls(ctx: QueryCtx, rows: Doc<"saved_items">[]) {
  return await Promise.all(
    rows.map(async ({ media, ...row }) => ({
      ...row,
      media: await Promise.all(
        media.map(async (m) => ({
          ...m,
          src: (m.storage_id && (await ctx.storage.getUrl(m.storage_id))) || m.url,
        })),
      ),
    })),
  );
}

/**
 * One status bucket, newest saved first. A tag matches the agent's tags or
 * the platform's collection names.
 */
export const list = query({
  args: {
    status: v.optional(savedStatus),
    tag: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(savedItemView),
  handler: async (ctx, { status = "new", tag, paginationOpts }) => {
    await assertAllowed(ctx);
    const result = await ctx.db
      .query("saved_items")
      .withIndex("by_status", (q) => q.eq("status", status))
      .order("desc")
      .paginate(paginationOpts);
    const rows = tag
      ? result.page.filter((row) => row.tags.includes(tag) || row.collections.includes(tag))
      : result.page;
    const page = await withMediaUrls(ctx, rows);
    return { ...result, page };
  },
});

/**
 * Streams one status bucket newest-first until `limit` items matching `tag`
 * (or collection name) are collected, so a tag whose items sit past the first
 * 25 rows never returns an empty page before matching rows.
 */
export const listByTag = query({
  args: {
    status: v.optional(savedStatus),
    tag: v.string(),
    limit: v.optional(v.number()),
  },
  returns: v.object({
    items: v.array(savedItemView),
    hasMore: v.boolean(),
  }),
  handler: async (ctx, { status = "new", tag, limit = 25 }) => {
    await assertAllowed(ctx);
    const cap = Math.max(1, Math.min(200, Math.floor(Number.isFinite(limit) ? limit : 25)));
    const matched: Doc<"saved_items">[] = [];
    let hasMore = false;
    for await (const row of ctx.db
      .query("saved_items")
      .withIndex("by_status", (q) => q.eq("status", status))
      .order("desc")) {
      if (!row.tags.includes(tag) && !row.collections.includes(tag)) continue;
      if (matched.length < cap) {
        matched.push(row);
      } else {
        hasMore = true;
        break;
      }
    }
    return { items: await withMediaUrls(ctx, matched), hasMore };
  },
});

export const setStatus = authedMutation({
  args: { id: v.id("saved_items"), status: savedStatus },
  handler: async (ctx, { id, status }) => {
    await ctx.db.patch(id, {
      status,
      processed_at: status === "new" ? undefined : new Date().toISOString(),
    });
  },
});

export const setNotes = authedMutation({
  args: { id: v.id("saved_items"), notes: v.string() },
  handler: async (ctx, { id, notes }) => {
    await ctx.db.patch(id, { notes });
  },
});

export const tagCounts = query({
  args: { status: v.optional(savedStatus) },
  returns: v.array(v.object({ tag: v.string(), count: v.number() })),
  handler: async (ctx, { status }) => {
    await assertAllowed(ctx);
    const counts = new Map<string, number>();
    const stream = status
      ? ctx.db.query("saved_items").withIndex("by_status", (q) => q.eq("status", status))
      : ctx.db.query("saved_items");
    for await (const row of stream) {
      for (const tag of new Set([...row.tags, ...row.collections])) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  },
});
