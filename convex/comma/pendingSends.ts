import { ConvexError, v } from "convex/values";

import { NOT_SENT_AFTER_MS, NOT_SENT_ERROR, isPendingGuid, pendingGuid } from "../../apps/imsg/shared/pending-send";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { assertAllowed } from "../_lib/authed";
import type { CommaPendingSendState } from "../schema/comma/validators";

import { internalMutation, mutation } from "./changeLog";
import { findMessage } from "./conversationLookup";
import { EXPIRING_KINDS, enqueueCommand } from "./enqueue";
import { laneOfRow } from "./lanes";
import { FLAT_MESSAGE_UNSET, isPreviewable, messageImessage, scopeOf } from "./messageShape";
import { carryTempAnchor, refreshMentionAnchor } from "./triage";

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

/** Slack and Gmail check unknown sends at 20 s and 2 min; refuse Retry during that window so it never sends a duplicate. */
const UNKNOWN_CHECK_WINDOW_MS = 2 * 60_000 + 15_000;

/**
 * Sends a stranded send again as a new send under `retryKey`, in place of the old bubble. Only the user asks for
 * this: an unknown send may have gone out, so nothing retries one on its own.
 */
export const retrySend = mutation({
  args: { clientKey: v.string(), retryKey: v.string() },
  returns: v.id("comma_outbox"),
  handler: async (ctx, { clientKey, retryKey }) => {
    await assertAllowed(ctx);
    const retried = await ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", retryKey)).unique();
    if (retried) return retried._id;
    const row = await sendRow(ctx, clientKey);
    if (!row?.conversationId || (row.status !== "failed" && row.status !== "unknown")) throw new ConvexError("Only a send that did not go out can be retried");
    if (row.status === "unknown" && laneOfRow(row).onUnknown && Date.now() - row.updatedAt < UNKNOWN_CHECK_WINDOW_MS) {
      throw new ConvexError("Still checking whether this send went through. Wait a moment before trying again.");
    }
    if (row.retriedAs) {
      const prior = await sendRow(ctx, row.retriedAs);
      if (prior && prior.status !== "failed" && prior.status !== "unknown") return prior._id;
    }
    const pending = await pendingRow(ctx, clientKey);
    if (pending) await ctx.db.delete(pending._id);
    const { id } = await enqueueCommand(ctx, { clientKey: retryKey, conversationId: row.conversationId, payload: row.payload });
    await ctx.db.patch(row._id, { retriedAs: retryKey });
    return id;
  },
});
