import { ConvexError, v } from "convex/values";

import { NOT_SENT_AFTER_MS, NOT_SENT_ERROR, isPendingGuid, pendingGuid } from "../../apps/imsg/shared/pending-send";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { assertAllowed } from "../_lib/authed";
import type { CommandResult, CommaPendingSendState } from "../schema/comma/validators";

import { internalMutation, mutation } from "./changeLog";
import { findMessage } from "./conversationLookup";
import { beingChecked, enqueueCommand, EXPIRING_KINDS, STILL_CHECKING } from "./enqueue";
import { FLAT_MESSAGE_UNSET, isPreviewable, messageImessage, scopeOf } from "./messageShape";
import { carryRetractedAnchor, carryTempAnchor, refreshMentionAnchor } from "./triage";

/**
 * The lifecycle of a message the user sent that has not landed yet, for any platform. Its pending row in
 * comma_messages is the bubble every client draws; the outbox row is the work. Enqueue creates both (enqueue.ts);
 * each transition below keeps the two in step: claim, land (by receipt or by the platform's echo), strand, cancel
 * and retry. See apps/imsg/shared/pending-send.ts for the states.
 */

type ConversationId = Id<"comma_conversations">;

async function sendRow(ctx: MutationCtx, clientKey: string): Promise<Doc<"comma_outbox"> | null> {
  const row = await ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", clientKey)).unique();
  return row?.payload.kind === "send" ? row : null;
}

/** The bubble of the send queued under `clientKey`, in its route's account. */
async function pendingRow(ctx: MutationCtx, clientKey: string): Promise<Doc<"comma_messages"> | null> {
  const route = (await sendRow(ctx, clientKey))?.route;
  return await findMessage(ctx, scopeOf(route ?? {}), pendingGuid(clientKey));
}

/** The executor took the send, so it is on its way and can no longer be cancelled. */
export async function claimPendingSend(ctx: MutationCtx, clientKey: string): Promise<void> {
  const row = await pendingRow(ctx, clientKey);
  if (row) await ctx.db.patch(row._id, { sendState: "sending" });
}

/**
 * A send that failed, whose outcome is unknown, or that nothing took in time is no longer in flight. Its bubble
 * takes that moment and sorts among the messages around its attempt instead of staying below the thread with the
 * sends still queued.
 */
export async function strandPendingSend(ctx: MutationCtx, clientKey: string, sendState: Extract<CommaPendingSendState, "failed" | "notSent">): Promise<void> {
  const row = await pendingRow(ctx, clientKey);
  if (!row) return;
  const imessage = messageImessage(row);
  await ctx.db.patch(row._id, { dateCreated: Date.now(), sendState, ...(imessage ? { imessage: { ...imessage, error: 1 }, ...FLAT_MESSAGE_UNSET } : {}) });
  await refreshLastMessage(ctx, row.conversationId);
}

/**
 * A queued send, attachment or new chat nothing took in time never goes out: it fails as Not sent, and the user
 * decides whether to retry.
 */
export async function expireIfStale(ctx: MutationCtx, row: Doc<"comma_outbox">, now: number): Promise<boolean> {
  if (!EXPIRING_KINDS.has(row.payload.kind) || row.status !== "pending" || now - row.createdAt < NOT_SENT_AFTER_MS) return false;
  await ctx.db.patch(row._id, { status: "failed", error: NOT_SENT_ERROR, updatedAt: now });
  if (row.payload.kind === "send") await strandPendingSend(ctx, row.clientKey, "notSent");
  return true;
}

export const expire = internalMutation({
  args: { clientKey: v.string() },
  returns: v.null(),
  handler: async (ctx, { clientKey }) => {
    const row = await ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", clientKey)).unique();
    if (row) await expireIfStale(ctx, row, Date.now());
    return null;
  },
});

async function retire(ctx: MutationCtx, pending: Doc<"comma_messages">, realGuid: string): Promise<void> {
  await ctx.db.delete(pending._id);
  await carryTempAnchor(ctx, pending.conversationId, pending.guid, realGuid);
}

/**
 * The executor's receipt for a send. Platform echoes often omit the clientKey, so a confirmed send cannot wait for
 * a tagged echo to retire its pending row. It goes once the real row has landed; deleting it sooner blanked the
 * bubble and the sidebar preview until the echo arrived.
 */
export async function completePendingSend(ctx: MutationCtx, clientKey: string, status: "sent" | "failed" | "unknown", resultGuid?: string): Promise<void> {
  const pending = await pendingRow(ctx, clientKey);
  if (!pending) return;
  if (status !== "sent") return await strandPendingSend(ctx, clientKey, "failed");
  const real = resultGuid ? await findMessage(ctx, scopeOf(pending), resultGuid) : null;
  if (resultGuid && !real) return;
  if (resultGuid && real && real.conversationId === pending.conversationId) await retire(ctx, pending, resultGuid);
  else await ctx.db.delete(pending._id);
  // An echo that beat this receipt left the pending row as the newest row and the preview.
  await refreshLastMessage(ctx, pending.conversationId);
}

/** A conversation's preview: its newest in-flight send, else its newest previewable message. A channel thread's mention anchor follows. */
export async function refreshLastMessage(ctx: MutationCtx, conversationId: Id<"comma_conversations">): Promise<void> {
  const conversation = await ctx.db.get(conversationId);
  if (!conversation) return;
  await refreshMentionAnchor(ctx, conversation);
  // A send lands with the time the Mac sent it, later than the sends still queued behind it.
  let newest = await newestInFlight(ctx, conversationId);
  if (!newest) {
    for await (const message of ctx.db
      .query("comma_messages")
      .withIndex("by_conversation_date", (q) => q.eq("conversationId", conversationId))
      .order("desc")) {
      if (isPreviewable(message)) {
        newest = message;
        break;
      }
    }
  }
  if (!newest) {
    const preview = conversation.lastMessage;
    if (!preview) return;
    const stored = await findMessage(ctx, scopeOf(conversation), preview.guid);
    const stale = isPendingGuid(preview.guid) ? !stored : Boolean(stored && !isPreviewable(stored));
    if (stale) await ctx.db.patch(conversationId, { lastMessage: undefined });
    return;
  }
  await carryRetractedAnchor(ctx, conversation, newest);
  await ctx.db.patch(conversationId, {
    lastMessage: {
      guid: newest.guid,
      text: newest.text,
      dateCreated: newest.dateCreated,
      isFromMe: newest.isFromMe,
      senderName: newest.sender?.name ?? null,
      hasAttachments: newest.attachmentGuids.length > 0,
      ...(newest.mentionsMe ? { mentionsMe: true } : {}),
      ...(newest.sendState ? { sendState: newest.sendState } : {}),
    },
    lastMessageAt: Math.max(conversation.lastMessageAt, newest.dateCreated),
  });
}

/** An ingested message that is a queued send's platform copy, by the clientKey it carries or the send the outbox confirmed. */
export async function landEcho(ctx: MutationCtx, message: Pick<Doc<"comma_messages">, "guid" | "clientKey" | "conversationId">): Promise<void> {
  if (isPendingGuid(message.guid)) return;
  const clientKey = message.clientKey ?? (await ctx.db.query("comma_outbox")
    .withIndex("by_resultGuid", (q) => q.eq("resultGuid", message.guid)).first())?.clientKey;
  const pending = clientKey ? await pendingRow(ctx, clientKey) : null;
  if (!pending) return;
  if (pending.conversationId === message.conversationId) {
    await retire(ctx, pending, message.guid);
    return;
  }
  await ctx.db.delete(pending._id);
  await refreshLastMessage(ctx, pending.conversationId);
}

/** How far before its enqueue a send's copy may be dated, for clock skew between Convex and the Mac. */
const SKEW_MS = 15_000;
/** How long after the Mini took a send Messages may date its copy. The same words written later are another message. */
const LATE_MS = 60_000;
/** The last moment a send's copy can carry. The Mini takes it before it expires, however long the outcome then stays lost. */
const copyBy = (row: Doc<"comma_outbox">) => Math.min(row.updatedAt, row.createdAt + NOT_SENT_AFTER_MS) + LATE_MS;

/** The Mini's receipt for a send, from the copy it reported. The app that sent it is waiting for one and calls anything less a failure. */
function receiptOf(copy: Doc<"comma_messages">, clientKey: string): CommandResult | undefined {
  const imessage = messageImessage(copy);
  if (!imessage) return undefined;
  return { kind: "send", message: {
    guid: copy.guid, chatGuid: imessage.chatGuid, text: copy.text, dateCreated: copy.dateCreated, dateRead: null, dateDelivered: copy.dateDelivered ?? null,
    isFromMe: true, service: imessage.service, sender: null, attachments: [], mentions: copy.mentions, special: null, sendEffect: imessage.sendEffect ?? null, reactions: [],
    replyToGuid: copy.replyToGuid ?? null, replyToPreview: null, replyToFromMe: null, isGroupEvent: false, error: imessage.error, edited: copy.edited, retracted: false, clientKey,
  } };
}

/**
 * An iMessage send whose outcome is unknown lands on the copy the Mac reports. That copy carries the send's key only
 * when the Mini hears it arrive, so one read after a restart is known by its words: the first the user sent about then
 * that no other send owns. It takes the key, so the app that sent it drops its own failed bubble.
 */
export async function landLostImessage(ctx: MutationCtx, { clientKey }: Pick<Doc<"comma_outbox">, "clientKey">): Promise<void> {
  const row = await sendRow(ctx, clientKey);
  if (row?.status !== "unknown" || row.payload.kind !== "send" || !row.conversationId) return;
  const text = row.payload.text.trim();
  const around = ctx.db.query("comma_messages").withIndex("by_conversation_date", (q) => q.eq("conversationId", row.conversationId!)
    .gte("dateCreated", row.createdAt - SKEW_MS).lte("dateCreated", copyBy(row)));
  for await (const message of around) {
    if (!isUnkeyedCopy(message) && message.clientKey !== clientKey) continue;
    if (message.sendState || message.text.trim() !== text) continue;
    const owner = message.clientKey ?? (await ctx.db.query("comma_outbox").withIndex("by_resultGuid", (q) => q.eq("resultGuid", message.guid)).first())?.clientKey;
    if (owner && owner !== clientKey) continue;
    await ctx.db.patch(row._id, { status: "sent", error: undefined, resultGuid: message.guid, result: receiptOf(message, clientKey), updatedAt: Date.now() });
    if (!message.clientKey) await ctx.db.patch(message._id, { clientKey });
    await completePendingSend(ctx, clientKey, "sent", message.guid);
    return;
  }
}

type Copy = Pick<Doc<"comma_messages">, "conversationId" | "dateCreated" | "isFromMe" | "clientKey" | "sendState" | "retracted" | "isGroupEvent" | "text" | "imessage">;
const isUnkeyedCopy = (message: Copy): boolean => message.isFromMe && !message.clientKey && isPreviewable(message) && !message.imessage?.error;

/** A message of the user's the Mac reports without a key: a send in its conversation whose outcome is unknown may be it. */
export async function landUnkeyedCopy(ctx: MutationCtx, message: Copy): Promise<void> {
  if (!isUnkeyedCopy(message)) return;
  const at = message.dateCreated;
  const unknown = await ctx.db.query("comma_outbox").withIndex("by_status_createdAt", (q) => q.eq("status", "unknown").gte("createdAt", at - NOT_SENT_AFTER_MS - LATE_MS).lte("createdAt", at + SKEW_MS)).take(100);
  for (const row of unknown) {
    if (row.payload.kind !== "send" || row.lane !== "imessage" || row.conversationId !== message.conversationId) continue;
    if (row.payload.text.trim() === message.text.trim()) await landLostImessage(ctx, row);
  }
}

/** The pending row of the newest send the executor has not finished. */
export async function newestInFlight(ctx: MutationCtx, conversationId: ConversationId): Promise<Doc<"comma_messages"> | null> {
  let newest: Doc<"comma_outbox"> | null = null;
  for (const status of ["pending", "claimed"] as const) {
    // ponytail: scans only the 50 newest commands per status; past that the preview falls back to date order.
    const queued = await ctx.db.query("comma_outbox").withIndex("by_status_createdAt", (q) => q.eq("status", status)).order("desc").take(50);
    const send = queued.find((row) => row.conversationId === conversationId && row.payload.kind === "send");
    if (send && (!newest || send._creationTime > newest._creationTime)) newest = send;
  }
  return newest ? await pendingRow(ctx, newest.clientKey) : null;
}

/**
 * Removes a send nothing has taken yet, so it never goes out, or discards one that did not go out. False while the
 * executor has it or once it went.
 */
export const cancelSend = mutation({
  args: { clientKey: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { clientKey }) => {
    await assertAllowed(ctx);
    const row = await sendRow(ctx, clientKey);
    if (!row) return true;
    if (row.status === "claimed" || row.status === "sent") return false;
    // Read the pending row before deleting the outbox row, because pendingRow resolves its route from the outbox row.
    const pending = await pendingRow(ctx, clientKey);
    await ctx.db.delete(row._id);
    if (pending) {
      await ctx.db.delete(pending._id);
      await refreshLastMessage(ctx, pending.conversationId);
    }
    return true;
  },
});

/**
 * Sends a stranded send again as a new send under `retryKey`, in place of the old bubble. Only the user asks for
 * this: an unknown send may have gone out, so nothing retries one on its own. A device can still show an earlier try,
 * so the last one decides. `clientSentAt`: when the user tapped, so a tap on a dead connection never goes out hours later.
 */
export const retrySend = mutation({
  args: { clientKey: v.string(), retryKey: v.string(), clientSentAt: v.optional(v.number()) },
  returns: v.id("comma_outbox"),
  handler: async (ctx, { clientKey, retryKey, clientSentAt }) => {
    await assertAllowed(ctx);
    const retried = await ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", retryKey)).unique();
    if (retried) return retried._id;
    const tapped = await sendRow(ctx, clientKey);
    if (!tapped?.conversationId || (tapped.status !== "failed" && tapped.status !== "unknown")) throw new ConvexError("Only a send that did not go out can be retried");
    let row = tapped;
    while (row.retriedAs) {
      const next = await sendRow(ctx, row.retriedAs);
      if (!next) break;
      row = next;
    }
    if (row.status !== "failed" && row.status !== "unknown") return row._id;
    if (beingChecked(row)) throw new ConvexError(STILL_CHECKING);
    const { id } = await enqueueCommand(ctx, { clientKey: retryKey, conversationId: tapped.conversationId, payload: row.payload, clientSentAt });
    for (const key of new Set([clientKey, row.clientKey])) {
      const pending = await pendingRow(ctx, key);
      if (pending) await ctx.db.delete(pending._id);
    }
    await ctx.db.patch(row._id, { retriedAs: retryKey });
    return id;
  },
});
