import { v, type Infer } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalQuery, query, type QueryCtx } from "../_generated/server";
import { assertAllowed } from "../_lib/authed";

import { internalMutation } from "./changeLog";
import { FOLLOWED, SHARDS, type FollowedTable } from "./followed";

/**
 * What a device needs to keep its own copy of Comma's rows and stay in step with them. Nothing here writes a message,
 * marks one read, or changes what an existing function returns.
 *
 * A device notes its place, reads every followed table once with `fill`, and from then on watches `follow` from that
 * place. One `follow` answer is read at one moment, so applying it whole keeps the copy at a moment the server was in.
 */

const FILL_PAGE = 200;
/** Rows one answer carries at most; with `more`, the device asks again before it applies anything. */
const FOLLOW_ROWS = 400;
const TRIM_LINES = 500;
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

const followedTable = v.union(...FOLLOWED.map((table) => v.literal(table)));

/** A device's place: how many lines of each shard it has seen. */
const place = v.array(v.number());

const row = v.object({ table: followedTable, id: v.string(), row: v.union(v.any(), v.null()) });
type Row = Infer<typeof row>;
/** Signed addresses for the files the rows name, by storage id. */
const urls = v.record(v.string(), v.string());

const STORAGE_FIELDS = ["photoStorageId", "groupPhotoStorageId", "thumbStorageId", "originalStorageId"] as const;

/** An account's row without its credentials, which never leave the server. */
function shared(table: FollowedTable, doc: Doc<FollowedTable>): unknown {
  if (table !== "comma_accounts") return doc;
  const { credentials: _credentials, ...rest } = doc as Doc<"comma_accounts">;
  return rest;
}

async function fileUrls(ctx: QueryCtx, docs: readonly unknown[]): Promise<Record<string, string>> {
  const ids = new Set<Id<"_storage">>();
  for (const doc of docs) {
    for (const field of STORAGE_FIELDS) {
      const id = (doc as Partial<Record<typeof field, Id<"_storage">>>)[field];
      if (id) ids.add(id);
    }
  }
  const found = await Promise.all([...ids].map(async (id) => [id as string, await ctx.storage.getUrl(id)] as const));
  return Object.fromEntries(found.filter((entry): entry is readonly [string, string] => entry[1] !== null));
}

async function version(ctx: QueryCtx): Promise<number> {
  return (await ctx.db.query("comma_copy_control").first())?.version ?? 0;
}

const followed = v.object({
  version: v.number(),
  /** The device's place once it has applied `rows`. */
  place,
  rows: v.array(row),
  urls,
  /** There is more than one answer holds. */
  more: v.boolean(),
  /** The log no longer reaches back to the device's place, so it must fill again. */
  refill: v.boolean(),
});

/** Everything that changed since `after`. Without `after`, only the current place, to note before a fill. */
export const follow = query({
  args: { after: v.optional(place) },
  returns: followed,
  handler: async (ctx, { after }): Promise<Infer<typeof followed>> => {
    await assertAllowed(ctx);
    const heads = new Map((await ctx.db.query("comma_copy_heads").collect()).map((head) => [head.shard, head]));
    const now = Array.from({ length: SHARDS }, (_, shard) => heads.get(shard)?.seq ?? 0);
    const answer = { version: await version(ctx), place: now, rows: [], urls: {}, more: false, refill: false };
    if (!after) return answer;
    // A place ahead of the log means the log was reset, and one behind the floor that lines were trimmed.
    if (after.length !== SHARDS || now.some((seq, shard) => after[shard]! > seq || after[shard]! < (heads.get(shard)?.floor ?? 0))) {
      return { ...answer, refill: true };
    }
    const reached = [...after];
    const changed = new Map<string, FollowedTable>();
    let more = false;
    for (let shard = 0; shard < SHARDS; shard++) {
      if (reached[shard] === now[shard]) continue;
      if (changed.size >= FOLLOW_ROWS) {
        more = true;
        break;
      }
      for await (const line of ctx.db.query("comma_copy_log").withIndex("by_shard_seq", (q) => q.eq("shard", shard).gt("seq", after[shard]!))) {
        for (const change of line.changes) changed.set(change.id, change.table as FollowedTable);
        reached[shard] = line.seq;
        if (changed.size >= FOLLOW_ROWS) break;
      }
      if (reached[shard] !== now[shard]) more = true;
    }
    // The rows as they are now: a line says which row changed, never what it held.
    const rows = await Promise.all([...changed].map(async ([id, table]): Promise<Row> => {
      const doc = await ctx.db.get(id as Id<FollowedTable>);
      return { table, id, row: doc && shared(table, doc) };
    }));
    return { ...answer, place: reached, rows, urls: await fileUrls(ctx, rows.map((entry) => entry.row ?? {})), more };
  },
});

/** One page of a followed table for a first fill, oldest rows first. */
export const fill = query({
  args: { table: followedTable, cursor: v.union(v.string(), v.null()) },
  returns: v.object({ rows: v.array(v.any()), urls, cursor: v.string(), done: v.boolean() }),
  handler: async (ctx, { table, cursor }) => {
    await assertAllowed(ctx);
    const page = await ctx.db.query(table).paginate({ cursor, numItems: FILL_PAGE });
    const rows = page.page.map((doc) => shared(table, doc));
    return { rows, urls: await fileUrls(ctx, rows), cursor: page.continueCursor, done: page.isDone };
  },
});

/**
 * Drops log lines older than 30 days and moves the shard's floor past them; a device further behind fills again.
 * One batch of one shard per run, so it never holds up a write, then the next.
 */
export const trim = internalMutation({
  args: { shard: v.number() },
  returns: v.null(),
  handler: async (ctx, { shard }) => {
    const lines = ctx.db.query("comma_copy_log").withIndex("by_shard_seq", (q) => q.eq("shard", shard));
    const before = Date.now() - KEEP_MS;
    const oldest = await lines.first();
    const expired = oldest && oldest._creationTime < before
      ? (await ctx.db.query("comma_copy_log").withIndex("by_shard_seq", (q) => q.eq("shard", shard)).take(TRIM_LINES))
        .filter((line) => line._creationTime < before)
      : [];
    const last = expired[expired.length - 1];
    if (last) {
      for (const line of expired) await ctx.db.delete(line._id);
      const head = await ctx.db.query("comma_copy_heads").withIndex("by_shard", (q) => q.eq("shard", shard)).unique();
      if (head) await ctx.db.patch(head._id, { floor: last.seq });
    }
    const next = expired.length === TRIM_LINES ? shard : shard + 1;
    if (next < SHARDS) await ctx.scheduler.runAfter(0, internal.comma.copy.trim, { shard: next });
    return null;
  },
});

/** Makes every device throw its copy away and fill again. */
export const raiseVersion = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const control = await ctx.db.query("comma_copy_control").first();
    const next = (control?.version ?? 0) + 1;
    if (control) await ctx.db.patch(control._id, { version: next });
    else await ctx.db.insert("comma_copy_control", { version: next });
    return next;
  },
});

/** Counts for an operator: how many lines the log holds and where each shard stands. */
export const health = internalQuery({
  args: {},
  returns: v.object({ version: v.number(), lines: v.number(), shards: v.array(v.object({ shard: v.number(), seq: v.number(), floor: v.number() })) }),
  handler: async (ctx) => {
    const heads = await ctx.db.query("comma_copy_heads").collect();
    return {
      version: await version(ctx),
      lines: heads.reduce((sum, head) => sum + head.seq - head.floor, 0),
      shards: heads.map(({ shard, seq, floor }) => ({ shard, seq, floor })),
    };
  },
});
