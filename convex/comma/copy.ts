import { v, type Infer } from "convex/values";

import { VIEWS_VERSION } from "../../apps/imsg/shared/views-version";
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
/** Convex refuses an answer over 8 MiB, and one email can hold 300 KB of HTML. */
const ANSWER_BYTES = 3 * 1024 * 1024;
/** Rows read together before their size is counted. A row is at most 1 MiB, so an answer stays under 7. */
const READ_TOGETHER = 4;
const encoder = new TextEncoder();
/** Rows one answer carries at most; with `more`, the device asks again before it applies anything. */
const FOLLOW_ROWS = 400;
/**
 * Changes one answer looks at. A busy row fills the log without adding to an answer, so after weeks away the rows and
 * bytes given would never end the read, and Convex refuses one that goes on too long. A line holds at most 1,000.
 */
const FOLLOW_LOOKS = 4_000;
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

/** The first `rows` rows of a shard's next line. */
const within = v.object({ shard: v.number(), rows: v.number() });

const followed = v.object({
  version: v.number(),
  /** The device's place once it has applied `rows`. */
  place,
  rows: v.array(row),
  urls,
  /** There is more than one answer holds. If it was cut inside a line, `within` says how much of that line was given. */
  within: v.optional(within),
  more: v.boolean(),
  /** The log no longer reaches back to the device's place, so it must fill again. */
  refill: v.boolean(),
});

/**
 * Everything that changed since `after`. Without `after`, only the current place, to note before a fill. An answer is
 * cut by size, even inside one line. With `more`, ask again from its `place` and `within` before applying any of it.
 */
export const follow = query({
  args: { after: v.optional(place), within: v.optional(within) },
  returns: followed,
  handler: async (ctx, { after, within: started }): Promise<Infer<typeof followed>> => {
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
    // The rows as they are now: a line says which row changed, never what it held.
    const rows = new Map<string, Row>();
    let bytes = 0;
    let looked = 0;
    let cut: { shard: number; rows: number } | undefined;
    let more = false;
    for (let shard = 0; shard < SHARDS && !more; shard++) {
      if (reached[shard] === now[shard]) continue;
      for await (const line of ctx.db.query("comma_copy_log").withIndex("by_shard_seq", (q) => q.eq("shard", shard).gt("seq", after[shard]!))) {
        const changes = line.changes as { table: FollowedTable; id: string }[];
        const given = started?.shard === shard && reached[shard] === after[shard] ? started.rows : 0;
        for (let i = given; i < changes.length && !cut; i += READ_TOGETHER) {
          const batch = changes.slice(i, i + READ_TOGETHER).filter(({ id }) => !rows.has(id));
          const read = await Promise.all(batch.map(async ({ table, id }): Promise<Row> => {
            const doc = await ctx.db.get(id as Id<FollowedTable>);
            return { table, id, row: doc && shared(table, doc) };
          }));
          for (const row of read) {
            rows.set(row.id, row);
            bytes += encoder.encode(JSON.stringify(row)).length;
          }
          if ((bytes >= ANSWER_BYTES || rows.size >= FOLLOW_ROWS) && i + READ_TOGETHER < changes.length) cut = { shard, rows: i + READ_TOGETHER };
        }
        if (!cut) reached[shard] = line.seq;
        // The line itself counts too, and by enough that a thousand small ones also end the read.
        looked += Math.max(changes.length, 4);
        if (cut || bytes >= ANSWER_BYTES || rows.size >= FOLLOW_ROWS || looked >= FOLLOW_LOOKS) {
          more = cut !== undefined || reached.some((seq, at) => seq !== now[at]);
          break;
        }
      }
    }
    const given = [...rows.values()];
    return { ...answer, place: reached, rows: given, urls: await fileUrls(ctx, given.map((entry) => entry.row ?? {})), more, ...(cut ? { within: cut } : {}) };
  },
});

/** One page of a followed table for a first fill, oldest rows first. */
export const fill = query({
  args: { table: followedTable, cursor: v.union(v.string(), v.null()) },
  returns: v.object({ rows: v.array(v.any()), urls, cursor: v.string(), done: v.boolean() }),
  handler: async (ctx, { table, cursor }) => {
    await assertAllowed(ctx);
    const page = await ctx.db.query(table).paginate({ cursor, numItems: FILL_PAGE, maximumBytesRead: ANSWER_BYTES });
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

/**
 * What a device needs to judge a difference between its copy and an answer from here: which view code answers, and the
 * copy version. A page carries its own view code and Convex is pushed apart from it, so the two can differ for a while.
 */
export const terms = query({
  args: {},
  returns: v.object({ views: v.string(), version: v.number() }),
  handler: async (ctx) => {
    await assertAllowed(ctx);
    return { views: VIEWS_VERSION, version: await version(ctx) };
  },
});

/** Makes every device throw its copy away and fill again, and lets one that fell back to the live queries read its copy again. */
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
