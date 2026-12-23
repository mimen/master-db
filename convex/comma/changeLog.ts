import type { WithoutSystemFields } from "convex/server";

import type { Doc, Id, TableNames } from "../_generated/dataModel";
// eslint-disable-next-line no-restricted-imports -- the one place the plain builders are wrapped
import { internalMutation as plainInternalMutation, mutation as plainMutation, type MutationCtx } from "../_generated/server";

/**
 * The change log a device follows to keep its copy of Comma (convex/comma/copy.ts reads it). Every mutation in
 * convex/comma and convex/identity is built with the `mutation` and `internalMutation` below, which note each write
 * to a followed table and add one log line before the mutation commits. ESLint refuses the plain builders there.
 *
 * A device has to see every change, so its place in the log can't be a time: two overlapping mutations commit in
 * either order, and one that started earlier can land later. A single counter would be exact, but every write would
 * wait for every other. So there are SHARDS counters, each mutation adds to one of them at random, and a device's
 * place is all of them together. Convex runs mutations as if one at a time, so a counter never skips or repeats.
 */
export const SHARDS = 32;

/** The tables a device keeps, in the order a first fill reads them: what the list needs, then the messages. */
export const FOLLOWED = [
  "comma_accounts",
  "comma_conversations",
  "comma_conversation_state",
  "comma_chat_aliases",
  "people",
  "identities",
  "tags",
  "chat_crm",
  "comma_messages",
  "comma_reactions",
  "comma_attachments",
] as const satisfies readonly TableNames[];
export type FollowedTable = (typeof FOLLOWED)[number];

/** A log line stays far below Convex's 8,192 items per array; a mutation that changes more writes several. */
const CHANGES_PER_LINE = 1_000;

const followed = new Set<string>(FOLLOWED);

export interface Change {
  table: FollowedTable;
  id: string;
  deleted?: true;
}

type Db = MutationCtx["db"];

function followedTable(db: Db, id: string): FollowedTable | undefined {
  return FOLLOWED.find((table) => db.normalizeId(table, id) !== null);
}

const plain = new WeakMap<object, Db>();

/**
 * Writes a field no screen shows, without telling devices. For a write that runs all day, such as Gmail's bookmark on
 * a thread (about 47,000 a day): each log line makes every open device ask again. The device's copy keeps the old value.
 */
export async function patchUnseen(ctx: Pick<MutationCtx, "db">, id: Id<"comma_conversations">, value: Partial<Doc<"comma_conversations">>): Promise<void> {
  await (plain.get(ctx.db) ?? ctx.db).patch(id, value);
}

/** `ctx.db` that remembers which followed rows it wrote. `flush` adds them to the log, in the same transaction. */
export function loggedDb(db: Db): { db: Db; flush: () => Promise<void> } {
  const changes = new Map<string, Change>();
  const note = (table: string | undefined, id: string, deleted = false) => {
    if (table !== undefined && followed.has(table)) changes.set(id, { table: table as FollowedTable, id, ...(deleted ? { deleted: true as const } : {}) });
  };
  // Convex takes `patch(id, value)` and `patch(table, id, value)`; replace and delete likewise.
  const write = (name: "patch" | "replace" | "delete", valueCount: 0 | 1) => async (...args: unknown[]) => {
    const named = args.length === valueCount + 2;
    const id = String(args[named ? 1 : 0]);
    await (db[name] as (...args: unknown[]) => Promise<void>)(...args);
    note(named ? String(args[0]) : followedTable(db, id), id, name === "delete");
  };
  const logged = Object.assign(Object.create(db) as Db, {
    insert: async <T extends TableNames>(table: T, value: WithoutSystemFields<Doc<T>>): Promise<Id<T>> => {
      const id = await db.insert(table, value);
      note(table, id);
      return id;
    },
    patch: write("patch", 1),
    replace: write("replace", 1),
    delete: write("delete", 0),
  });
  plain.set(logged, db);
  return {
    db: logged,
    async flush() {
      if (changes.size === 0) return;
      const shard = Math.floor(Math.random() * SHARDS);
      const head = await db.query("comma_copy_heads").withIndex("by_shard", (q) => q.eq("shard", shard)).unique();
      let seq = head?.seq ?? 0;
      const all = [...changes.values()];
      changes.clear();
      for (let start = 0; start < all.length; start += CHANGES_PER_LINE) {
        await db.insert("comma_copy_log", { shard, seq: ++seq, changes: all.slice(start, start + CHANGES_PER_LINE) });
      }
      if (head) await db.patch(head._id, { seq });
      else await db.insert("comma_copy_heads", { shard, seq, floor: 0 });
    },
  };
}

type Handler = (ctx: MutationCtx, args: unknown) => unknown;
type Definition = Handler | { handler: Handler };

function logged<Builder extends typeof plainMutation | typeof plainInternalMutation>(build: Builder): Builder {
  const wrap = (handler: Handler): Handler => async (ctx, args) => {
    const { db, flush } = loggedDb(ctx.db);
    const result = await handler({ ...ctx, db }, args);
    await flush();
    return result;
  };
  return ((definition: Definition) => (build as (definition: Definition) => unknown)(
    typeof definition === "function" ? wrap(definition) : { ...definition, handler: wrap(definition.handler) },
  )) as Builder;
}

/** Use these instead of the generated builders wherever a mutation can write a table a device keeps. */
export const mutation = logged(plainMutation);
export const internalMutation = logged(plainInternalMutation);
