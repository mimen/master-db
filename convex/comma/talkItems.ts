import { v } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "../_generated/server";
import { assertAllowed } from "../_lib/authed";

import { findConversation } from "./conversationLookup";
import { personDms } from "./personContext";
import { personForAddress } from "./photos";

/**
 * Talk items: things a bot tracks that Milad owes a conversation with a person. The bot that wrote a row is its only
 * writer; Milad closes rows from Comma. A row names a person, shown on every one-to-one with them and listed on their
 * newest iMessage one-to-one, or a group, channel or thread conversation, shown there only.
 */

type Item = Doc<"comma_talk_items">;

const DAY_MS = 24 * 60 * 60_000;
const RECENTLY_DONE_MS = 14 * DAY_MS;
const MERGE_HOPS = 5;

const isDay = (due: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return false;
  const [y, m, d] = due.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

/** Earliest due first, undated after, oldest first. */
const byDue = (a: Item, b: Item) =>
  a.due && b.due ? a.due.localeCompare(b.due) || a.updatedAt - b.updatedAt : a.due ? -1 : b.due ? 1 : a.updatedAt - b.updatedAt;

async function livePerson(ctx: QueryCtx, person: Doc<"people"> | null) {
  for (let hops = 0; person?.merged_into && hops < MERGE_HOPS; hops++) person = await ctx.db.get(person.merged_into);
  return person?.merged_into ? null : person;
}

/** The person a one-to-one conversation is with, or null for a group, channel, thread or unknown handle. */
async function personOf(ctx: QueryCtx, conversation: Doc<"comma_conversations">) {
  if (conversation.isGroup || conversation.participants.length !== 1) return null;
  return await livePerson(ctx, await personForAddress(ctx, conversation.participants[0]!.address));
}

/** The person and everyone merged into them, so rows written before a merge still show. */
async function mergedIds(ctx: QueryCtx, personId: Id<"people">) {
  const ids = [personId];
  for (let i = 0; i < ids.length && ids.length < 50; i++) {
    const merged = await ctx.db.query("people").withIndex("by_merged_into", (q) => q.eq("merged_into", ids[i])).take(20);
    ids.push(...merged.map((p) => p._id));
  }
  return ids;
}

const openRows = (rows: Item[]) => rows.filter((row) => row.doneAt === undefined);

async function hasAgentDraft(ctx: QueryCtx, conversationId: Id<"comma_conversations">) {
  const draft = await ctx.db.query("comma_drafts").withIndex("by_conversationId", (q) => q.eq("conversationId", conversationId)).unique();
  return draft?.source === "agent";
}

const target = v.object({ address: v.optional(v.string()), chatGuid: v.optional(v.string()), conversationId: v.optional(v.id("comma_conversations")) });

/** The bot's write path (Convex CLI, admin key). Upserting a closed item reopens it. */
export const upsert = internalMutation({
  args: { bot: v.string(), itemId: v.string(), to: target, why: v.string(), points: v.optional(v.array(v.string())), due: v.optional(v.string()) },
  returns: v.object({
    id: v.id("comma_talk_items"), created: v.boolean(),
    personId: v.optional(v.id("people")), conversationId: v.optional(v.id("comma_conversations")),
  }),
  handler: async (ctx, { bot, itemId, to, why, points, due }) => {
    if (!bot.trim() || !itemId.trim()) throw new Error("bot and itemId are required");
    if (!why.trim()) throw new Error("why is required");
    if (due !== undefined && !isDay(due)) throw new Error(`due must be YYYY-MM-DD, got ${due}`);
    const conversation = await findConversation(ctx, to);
    if (!conversation) throw new Error(`No conversation for ${to.conversationId ?? to.chatGuid ?? to.address}`);
    const person = await personOf(ctx, conversation);
    const keyed = person ? { personId: person._id, conversationId: undefined } : { personId: undefined, conversationId: conversation._id };
    const fields = { ...keyed, writtenTo: conversation._id, why, points: points?.length ? points : undefined, due, doneAt: undefined, doneBy: undefined, updatedAt: Date.now() };
    const existing = await ctx.db.query("comma_talk_items").withIndex("by_bot_itemId", (q) => q.eq("bot", bot).eq("itemId", itemId)).unique();
    if (existing) await ctx.db.patch(existing._id, fields);
    const id = existing?._id ?? await ctx.db.insert("comma_talk_items", { bot, itemId, ...fields });
    return { id, created: !existing, ...person ? { personId: person._id } : { conversationId: conversation._id } };
  },
});

export const close = internalMutation({
  args: { bot: v.string(), itemId: v.string() },
  returns: v.object({ closed: v.boolean() }),
  handler: async (ctx, { bot, itemId }) => {
    const row = await ctx.db.query("comma_talk_items").withIndex("by_bot_itemId", (q) => q.eq("bot", bot).eq("itemId", itemId)).unique();
    if (!row) throw new Error(`No talk item ${bot}/${itemId}`);
    if (row.doneAt !== undefined) return { closed: false };
    await ctx.db.patch(row._id, { doneAt: Date.now(), doneBy: "bot" });
    return { closed: true };
  },
});

/** A bot's open items and the ones closed in the last 14 days, so it sees what Milad tapped Done. */
export const listForBot = internalQuery({
  args: { bot: v.string() },
  returns: v.array(v.object({
    itemId: v.string(), why: v.string(), points: v.optional(v.array(v.string())), due: v.optional(v.string()),
    personId: v.optional(v.id("people")), conversationId: v.optional(v.id("comma_conversations")),
    doneAt: v.optional(v.number()), doneBy: v.optional(v.union(v.literal("bot"), v.literal("milad"))), updatedAt: v.number(),
  })),
  handler: async (ctx, { bot }) => {
    const since = Date.now() - RECENTLY_DONE_MS;
    // ponytail: a bot's first 2000 rows; add a by_bot_doneAt index if one bot ever keeps more.
    const rows = await ctx.db.query("comma_talk_items").withIndex("by_bot_itemId", (q) => q.eq("bot", bot)).take(2000);
    return rows.filter((row) => row.doneAt === undefined || row.doneAt >= since).map(({ _id, _creationTime, bot: _, writtenTo: __, ...row }) => row);
  },
});

/** Done and Done all. */
export const markDone = mutation({
  args: { ids: v.array(v.id("comma_talk_items")) },
  returns: v.null(),
  handler: async (ctx, { ids }) => {
    await assertAllowed(ctx);
    const doneAt = Date.now();
    for (const id of ids) {
      const row = await ctx.db.get(id);
      if (row && row.doneAt === undefined) await ctx.db.patch(id, { doneAt, doneBy: "milad" });
    }
    return null;
  },
});

/** The strip under a conversation's header: its own open items and, for a one-to-one, the person's. */
export const forConversation = query({
  args: { conversationId: v.id("comma_conversations") },
  returns: v.object({
    hasAgentDraft: v.boolean(),
    items: v.array(v.object({
      _id: v.id("comma_talk_items"), bot: v.string(), itemId: v.string(), why: v.string(),
      points: v.optional(v.array(v.string())), due: v.optional(v.string()),
    })),
  }),
  handler: async (ctx, { conversationId }) => {
    await assertAllowed(ctx);
    const conversation = await ctx.db.get(conversationId);
    if (!conversation) return { hasAgentDraft: false, items: [] };
    const rows = await ctx.db.query("comma_talk_items").withIndex("by_conversationId", (q) => q.eq("conversationId", conversationId)).take(100);
    const person = await personOf(ctx, conversation);
    for (const personId of person ? await mergedIds(ctx, person._id) : []) {
      rows.push(...await ctx.db.query("comma_talk_items").withIndex("by_personId", (q) => q.eq("personId", personId)).take(100));
    }
    const items = openRows(rows).sort(byDue).map(({ _id, bot, itemId, why, points, due }) => ({ _id, bot, itemId, why, points, due }));
    return { hasAgentDraft: items.length > 0 && await hasAgentDraft(ctx, conversationId), items };
  },
});

const listOpenEntry = v.object({
  conversationId: v.id("comma_conversations"), count: v.number(), due: v.optional(v.string()), why: v.string(), bots: v.array(v.string()),
});

/** The To talk to lens and Today: one entry per conversation with open items. */
export const listOpen = query({
  args: {},
  returns: v.array(listOpenEntry),
  handler: async (ctx) => {
    await assertAllowed(ctx);
    // ponytail: the first 500 open items; paginate if a larger backlog ever matters.
    const rows = (await ctx.db.query("comma_talk_items").withIndex("by_doneAt", (q) => q.eq("doneAt", undefined)).take(500)).sort(byDue);
    const homes = new Map<Id<"people">, Id<"comma_conversations"> | null>();
    const homeOf = async (personId: Id<"people">) => {
      if (!homes.has(personId)) {
        const person = await livePerson(ctx, await ctx.db.get(personId));
        const dms = person ? await personDms(ctx, person) : [];
        homes.set(personId, dms.reduce<Doc<"comma_conversations"> | null>((a, b) => (a && a.lastMessageAt >= b.lastMessageAt ? a : b), null)?._id ?? null);
      }
      return homes.get(personId)!;
    };
    const entries = new Map<Id<"comma_conversations">, { count: number; due?: string; why: string; bots: string[] }>();
    for (const row of rows) {
      const conversationId = row.conversationId ?? (row.personId ? await homeOf(row.personId) : null) ?? row.writtenTo;
      if (!conversationId) continue;
      const entry = entries.get(conversationId);
      if (!entry) entries.set(conversationId, { count: 1, ...row.due ? { due: row.due } : {}, why: row.why, bots: [row.bot] });
      else {
        entry.count++;
        if (!entry.bots.includes(row.bot)) entry.bots.push(row.bot);
      }
    }
    return [...entries].map(([conversationId, entry]) => ({ conversationId, ...entry }));
  },
});
