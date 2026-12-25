import { ConvexError, v } from "convex/values";

import { isPendingGuid, pendingClientKey } from "../../apps/imsg/shared/pending-send";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { assertAllowed } from "../_lib/authed";

import { reopenConversationChats, settleConversationChats } from "./agent";
import { mutation } from "./changeLog";
import { slack } from "./conversationIdentity";
import { findMessage } from "./conversationLookup";
import { enqueueCommand } from "./enqueue";
import { isAssociated, scopeOf } from "./messageShape";

/**
 * Comma's own per-conversation triage state: settle anchors, pins, mutes, marked-unread, read times and the
 * clear log. Convex is its only writer. Each public mutation and the outbox's compatibility path for clients
 * that still enqueue these kinds share the cores below. Only a read reaches the Mini, for its iMessage receipt.
 */

type ConversationId = Id<"comma_conversations">;
type StateFields = Partial<Omit<Doc<"comma_conversation_state">, "_id" | "_creationTime" | "conversationId" | "updatedAt">>;

export async function stateOf(ctx: MutationCtx, conversationId: ConversationId) {
  return await ctx.db.query("comma_conversation_state")
    .withIndex("by_conversationId", (q) => q.eq("conversationId", conversationId)).unique();
}

export async function writeState(ctx: MutationCtx, conversationId: ConversationId, fields: StateFields): Promise<void> {
  const row = await stateOf(ctx, conversationId);
  const updatedAt = Date.now();
  if (row) await ctx.db.patch(row._id, { ...fields, updatedAt });
  else await ctx.db.insert("comma_conversation_state", {
    conversationId, mutedUnresponded: false, markedUnread: false, pinned: false, readAt: 0, ...fields, updatedAt,
  });
}

function eventsFor(ctx: MutationCtx, conversationId: ConversationId, messageGuid: string) {
  return ctx.db.query("comma_triage_events")
    .withIndex("by_conversation_message", (q) => q.eq("conversationId", conversationId).eq("messageGuid", messageGuid));
}

async function logClear(ctx: MutationCtx, conversationId: ConversationId, messageGuid: string, reason: "reply" | "dismiss", clearedAt: number) {
  if (await eventsFor(ctx, conversationId, messageGuid).filter((q) => q.eq(q.field("reason"), reason)).first()) return;
  await ctx.db.insert("comma_triage_events", { conversationId, messageGuid, reason, clearedAt });
}

export async function conversationOf(ctx: MutationCtx, conversationId: ConversationId): Promise<Doc<"comma_conversations">> {
  const conversation = await ctx.db.get(conversationId);
  if (!conversation) throw new ConvexError("Conversation not found");
  return conversation;
}

/** A settle taken on a pending row still names the last message once its send lands as that message. */
async function sameSend(ctx: MutationCtx, conversation: Doc<"comma_conversations">, anchor: string, lastGuid: string): Promise<boolean> {
  const clientKey = pendingClientKey(anchor);
  if (clientKey === null) return false;
  const send = await ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", clientKey)).unique();
  if (send?.payload.kind === "send" && send.resultGuid === lastGuid) return true;
  const real = await findMessage(ctx, scopeOf(conversation), lastGuid);
  return real?.clientKey === clientKey;
}

/**
 * Who moved a conversation's triage state. The user's settle of an email thread is written back to Gmail as an archive
 * (its unsettle as an unarchive); a move Gmail itself reported (`mailbox`) is not. `quiet` leaves no clear in the log, for
 * settles a backfill or resync finds rather than ones the user made, so Today's cleared count does not jump.
 */
export type TriageSource = { by: "user" } | { by: "mailbox"; quiet: boolean };
const USER: TriageSource = { by: "user" };

/** Queues the user's settle or unsettle of an email thread for Gmail, and clears the last refusal's error. */
async function writeBack(ctx: MutationCtx, conversation: Doc<"comma_conversations">, source: TriageSource,
  payload: { kind: "archive"; anchor: string } | { kind: "unarchive" }): Promise<Id<"comma_outbox"> | null> {
  if (conversation.platform !== "gmail" || source.by !== "user") return null;
  if (conversation.gmail?.archiveError) await ctx.db.patch(conversation._id, { gmail: { ...conversation.gmail, archiveError: undefined } });
  const { id } = await enqueueCommand(ctx, { clientKey: `${payload.kind}-${conversation._id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, conversationId: conversation._id, payload });
  return id;
}

/** A settle is Done: it ends a snooze and clears what resurfaced. A follow-up still waiting outlives it. */
async function handledDeferrals(ctx: MutationCtx, conversationId: ConversationId): Promise<StateFields> {
  const row = await stateOf(ctx, conversationId);
  if (row?.snooze) await ctx.scheduler.cancel(row.snooze.job);
  return { snooze: undefined, snoozeReturn: undefined, ...(row?.followUp?.due ? { followUp: undefined } : {}) };
}

/**
 * A channel thread's newest mention of Milad by someone else that he hasn't replied after, reading back from the
 * newest message to the thread's root, which lives in its channel. Undefined on any other conversation.
 */
export async function mentionAnchorOf(ctx: QueryCtx, conversation: Doc<"comma_conversations">): Promise<Doc<"comma_messages"> | undefined> {
  if (!conversation.slack?.inChannel || conversation.slack.following === false) return undefined;
  const { channel, threadTs } = conversation.slack;
  const answers = (message: Doc<"comma_messages">) => message.isFromMe ? null : message.mentionsMe ? message : undefined;
  for await (const message of ctx.db.query("comma_messages")
    .withIndex("by_conversation_date", (q) => q.eq("conversationId", conversation._id)).order("desc")) {
    if (isAssociated(message) || message.retracted || isPendingGuid(message.guid)) continue;
    const found = answers(message);
    if (found !== undefined) return found ?? undefined;
  }
  const root = await findMessage(ctx, scopeOf(conversation), slack.messageGuid(channel, threadTs!));
  return root && !root.retracted ? answers(root) ?? undefined : undefined;
}

/**
 * Keeps a channel thread's mention anchor in step with its messages. Every write that changes them calls this. A
 * settle of a message at or after the mention, such as one taken before the mention rule, dismisses the mention.
 */
export async function refreshMentionAnchor(ctx: MutationCtx, conversation: Doc<"comma_conversations">): Promise<void> {
  if (!conversation.slack?.inChannel) return;
  const anchor = await mentionAnchorOf(ctx, conversation);
  const row = await stateOf(ctx, conversation._id);
  const dismissed = anchor && row?.dismissedUnrespondedGuid && row.dismissedUnrespondedGuid !== anchor.guid
    ? await findMessage(ctx, scopeOf(conversation), row.dismissedUnrespondedGuid) : null;
  const covers = !!dismissed && dismissed.dateCreated >= anchor!.dateCreated;
  if ((row?.mentionAnchor === anchor?.guid && !covers) || (!row && !anchor)) return;
  await writeState(ctx, conversation._id, { mentionAnchor: anchor?.guid, ...(covers ? { dismissedUnrespondedGuid: anchor!.guid } : {}) });
}

/**
 * Settles the conversation on its last message, the one every client shows and computeFlags compares. With an
 * anchor, a different last message rejects the settle, so a message the user has not seen is never dismissed. A
 * channel thread's settle dismisses its mention, which is what its flags read.
 * Returns the archive an email thread's settle queued for Gmail, which the client watches for a refusal.
 */
export async function settleConversation(ctx: MutationCtx, conversationId: ConversationId, anchor?: string, source = USER): Promise<Id<"comma_outbox"> | null> {
  const conversation = await conversationOf(ctx, conversationId);
  const last = conversation.lastMessage;
  if (!last) throw new ConvexError("chat has no last message");
  if (anchor !== undefined && anchor !== last.guid && !(await sameSend(ctx, conversation, anchor, last.guid))) throw new ConvexError("latest message changed");
  const mention = (await stateOf(ctx, conversationId))?.mentionAnchor;
  const mentionDismiss = conversation.slack?.inChannel ? mention : undefined;
  await writeState(ctx, conversationId, {
    ...(mentionDismiss ? { dismissedUnrespondedGuid: mentionDismiss } : {}),
    ...(last.isFromMe ? { dismissedWaitingGuid: last.guid } : { dismissedUnrespondedGuid: mention ?? last.guid }),
    ...await handledDeferrals(ctx, conversationId),
  });
  if (source.by === "user" || !source.quiet) await logClear(ctx, conversationId, mentionDismiss ?? last.guid, "dismiss", Date.now());
  await settleConversationChats(ctx, conversationId);
  return await writeBack(ctx, conversation, source, { kind: "archive", anchor: last.guid });
}

/** Clears both anchors, since the opposite one can hold a stale dismissal, and takes back the settle's clear. */
export async function unsettleConversation(ctx: MutationCtx, conversationId: ConversationId, source = USER): Promise<void> {
  const conversation = await conversationOf(ctx, conversationId);
  const row = await stateOf(ctx, conversationId);
  for (const anchor of [row?.dismissedUnrespondedGuid, row?.dismissedWaitingGuid]) {
    if (anchor === undefined) continue;
    for (const event of await eventsFor(ctx, conversationId, anchor).collect()) {
      if (event.reason === "dismiss") await ctx.db.delete(event._id);
    }
  }
  if (row) await ctx.db.patch(row._id, { dismissedUnrespondedGuid: undefined, dismissedWaitingGuid: undefined, updatedAt: Date.now() });
  await reopenConversationChats(ctx, conversationId);
  await writeBack(ctx, conversation, source, { kind: "unarchive" });
}

export async function setConversationFlag(ctx: MutationCtx, conversationId: ConversationId,
  fields: Pick<StateFields, "pinned" | "mutedUnresponded" | "markedUnread">): Promise<void> {
  await conversationOf(ctx, conversationId);
  await writeState(ctx, conversationId, fields);
}

/** readAt never moves back, never past now, and never past the newest message currently mirrored so late arrivals still count as unread. */
export async function readConversation(ctx: MutationCtx, conversationId: ConversationId, at: number): Promise<void> {
  const conversation = await conversationOf(ctx, conversationId);
  const prior = (await stateOf(ctx, conversationId))?.readAt ?? 0;
  const now = Date.now();
  const ceiling = conversation.lastMessageAt > 0 ? Math.min(now, conversation.lastMessageAt) : now;
  await writeState(ctx, conversationId, { readAt: Math.max(prior, Math.min(at, ceiling)), markedUnread: false });
}

/** A settle taken on a send still in flight anchored its temp row; the real message inherits it when the temp goes. */
export async function carryTempAnchor(ctx: MutationCtx, conversationId: ConversationId, tempGuid: string, realGuid: string): Promise<void> {
  const row = await stateOf(ctx, conversationId);
  if (row?.dismissedWaitingGuid === tempGuid) await ctx.db.patch(row._id, { dismissedWaitingGuid: realGuid });
  for (const event of await eventsFor(ctx, conversationId, tempGuid).collect()) await ctx.db.patch(event._id, { messageGuid: realGuid });
}

/**
 * A settle outlives the message it was made on. When that one is unsent or deleted, the older message that becomes the
 * last one was settled too, so it takes the settle and its clear. Not when the user takes back their own answer: what it
 * answered is owed again. A channel thread is settled on its mention instead.
 */
export async function carryRetractedAnchor(ctx: MutationCtx, conversation: Doc<"comma_conversations">, newest: Doc<"comma_messages">): Promise<void> {
  const gone = conversation.lastMessage?.guid;
  if (!gone || gone === newest.guid || newest.sendState || conversation.slack?.inChannel) return;
  const row = await stateOf(ctx, conversation._id);
  if (row?.dismissedUnrespondedGuid !== gone && row?.dismissedWaitingGuid !== gone) return;
  const message = await findMessage(ctx, scopeOf(conversation), gone);
  if (!message?.retracted || newest.dateCreated > message.dateCreated || (message.isFromMe && !newest.isFromMe)) return;
  await writeState(ctx, conversation._id, newest.isFromMe ? { dismissedWaitingGuid: newest.guid } : { dismissedUnrespondedGuid: newest.guid });
  // One clear per message: an older message that already has its own keeps it.
  if (await eventsFor(ctx, conversation._id, newest.guid).first()) return;
  for (const event of await eventsFor(ctx, conversation._id, gone).collect()) await ctx.db.patch(event._id, { messageGuid: newest.guid });
}

type Ingested = Pick<Doc<"comma_messages">, "conversationId" | "guid" | "dateCreated" | "isFromMe">;

/** How many rows a neighbour search reads past tapbacks, group events, unsent messages and temps before it gives up. */
const NEIGHBOR_SCAN = 10;

/** The real message just before or after `message`. A shared timestamp still counts: strict inequality dropped a reply sent in the same millisecond. */
async function neighbor(ctx: MutationCtx, message: Ingested, side: "before" | "after"): Promise<Doc<"comma_messages"> | null> {
  const scan = (limit: number) => ctx.db.query("comma_messages")
    .withIndex("by_conversation_date", (q) => side === "before"
      ? q.eq("conversationId", message.conversationId).lte("dateCreated", message.dateCreated)
      : q.eq("conversationId", message.conversationId).gte("dateCreated", message.dateCreated))
    .order(side === "before" ? "desc" : "asc")
    .take(limit);
  const real = (rows: Doc<"comma_messages">[]) =>
    rows.find((row) => row.guid !== message.guid && !isAssociated(row) && !row.retracted && !row.isGroupEvent && !isPendingGuid(row.guid)) ?? null;
  // Two rows (the message itself and its neighbour) almost always settle it. An email row runs to ~90KB, so reading
  // the full scan for every message of a long thread passed Convex's 16MB read limit on the first Gmail backfill.
  return real(await scan(2)) ?? real(await scan(NEIGHBOR_SCAN + 1));
}

/**
 * An inbound message whose next real message is an outbound one was answered, and the clear log records the reply
 * at that send's time. Both neighbours of each ingested message are checked: ingest can land a reply before its
 * inbound message, or in one batch with newer messages. Ingest replays messages, and an inbound message a settle
 * already cleared logs nothing, so each inbound message is logged at most once. Reads grow with the batch only.
 */
export async function logReplies(ctx: MutationCtx, ingested: readonly Ingested[]): Promise<void> {
  for (const message of ingested) {
    const inbound = message.isFromMe ? await neighbor(ctx, message, "before") : message;
    const reply = message.isFromMe ? message : await neighbor(ctx, message, "after");
    if (!inbound || inbound.isFromMe || !reply?.isFromMe) continue;
    if (await eventsFor(ctx, inbound.conversationId, inbound.guid).first()) continue;
    if ((await stateOf(ctx, inbound.conversationId))?.dismissedUnrespondedGuid === inbound.guid) continue;
    await ctx.db.insert("comma_triage_events", { conversationId: inbound.conversationId, messageGuid: inbound.guid, reason: "reply", clearedAt: reply.dateCreated });
  }
}

const conversationId = v.id("comma_conversations");

export const settle = mutation({
  args: { conversationId, anchor: v.optional(v.string()) },
  returns: v.union(v.id("comma_outbox"), v.null()),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    return await settleConversation(ctx, args.conversationId, args.anchor);
  },
});

export const unsettle = mutation({
  args: { conversationId },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    await unsettleConversation(ctx, args.conversationId);
    return null;
  },
});

export const setPinned = mutation({
  args: { conversationId, pinned: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    await setConversationFlag(ctx, args.conversationId, { pinned: args.pinned });
    return null;
  },
});

export const setMuted = mutation({
  args: { conversationId, muted: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    await setConversationFlag(ctx, args.conversationId, { mutedUnresponded: args.muted });
    return null;
  },
});

export const markUnread = mutation({
  args: { conversationId },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    await setConversationFlag(ctx, args.conversationId, { markedUnread: true });
    return null;
  },
});

/** Reads the conversation in Convex at once and queues the Mini's read receipt, whose outcome never undoes the read. */
export const markRead = mutation({
  args: { conversationId, at: v.number() },
  returns: v.id("comma_outbox"),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    await readConversation(ctx, args.conversationId, args.at);
    const { id } = await enqueueCommand(ctx, {
      clientKey: `markRead-${args.conversationId}-${Date.now()}`, conversationId: args.conversationId, payload: { kind: "markRead" },
    });
    return id;
  },
});
