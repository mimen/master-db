import { ConvexError, v } from "convex/values";

import { support } from "../../apps/imsg/shared/platform-profile";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import { assertAllowed } from "../_lib/authed";
import { draftListItem, type DraftAttachment } from "../schema/comma/validators";

import { internalMutation, mutation } from "./changeLog";
import { sendRoute } from "./conversationIdentity";
import { type ConversationRef, findConversation } from "./conversationLookup";
import { profileRoute } from "./routeSupport";

/** Refuses attachments on a conversation whose platform profile does not support them. */
export function assertDraftAttachmentsSupported(conversation: Doc<"comma_conversations">): void {
  const supported = support(profileRoute(sendRoute(conversation), conversation.isGroup), "attachments");
  if (!supported?.ok) throw new ConvexError(supported?.reason ?? "Attachments are not supported in this conversation");
}

async function draftFor(ctx: QueryCtx, conversationId: Id<"comma_conversations">): Promise<Doc<"comma_drafts"> | null> {
  return await ctx.db
    .query("comma_drafts")
    .withIndex("by_conversationId", (q) => q.eq("conversationId", conversationId))
    .unique();
}

export async function deleteConversationDraft(ctx: MutationCtx, conversationId: Id<"comma_conversations">): Promise<null> {
  const draft = await draftFor(ctx, conversationId);
  if (draft) await ctx.db.delete(draft._id);
  return null;
}

/** The composer's text. Editing an agent draft makes it the user's; attachments stay until sent or removed. */
export const setDraft = mutation({
  args: { conversationId: v.id("comma_conversations"), text: v.string() },
  returns: v.null(),
  handler: async (ctx, { conversationId, text }) => {
    await assertAllowed(ctx);
    const draft = await draftFor(ctx, conversationId);
    if (!text && !draft?.attachments?.length) return await deleteConversationDraft(ctx, conversationId);
    // The composer echoes a loaded draft back; that is not an edit.
    if (draft?.text === text) return null;
    const updatedAt = Date.now();
    if (draft) await ctx.db.patch(draft._id, { text, updatedAt, source: "user" });
    else await ctx.db.insert("comma_drafts", { conversationId, text, updatedAt, source: "user" });
    return null;
  },
});

export const clearDraft = mutation({
  args: { conversationId: v.id("comma_conversations") },
  returns: v.null(),
  handler: async (ctx, { conversationId }) => {
    await assertAllowed(ctx);
    return await deleteConversationDraft(ctx, conversationId);
  },
});

export const removeDraftAttachment = mutation({
  args: { conversationId: v.id("comma_conversations"), storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, { conversationId, storageId }) => {
    await assertAllowed(ctx);
    const draft = await draftFor(ctx, conversationId);
    if (!draft?.attachments) return null;
    const attachments = draft.attachments.filter((a) => a.storageId !== storageId);
    if (!draft.text && attachments.length === 0) await ctx.db.delete(draft._id);
    else await ctx.db.patch(draft._id, { attachments, updatedAt: Date.now() });
    return null;
  },
});

/**
 * The agent's write path (Convex CLI, admin key). Replaces an unowned or same-owner agent draft,
 * but never a user draft or another bot's pending draft unless forced. Attachments must come from
 * storeAttachment so the normal sendAttachment command finds their finalized upload.
 */
export const prepareDraft = internalMutation({
  args: {
    conversationId: v.optional(v.id("comma_conversations")),
    chatGuid: v.optional(v.string()),
    address: v.optional(v.string()),
    text: v.string(),
    note: v.optional(v.string()),
    attachments: v.optional(v.array(v.id("_storage"))),
    force: v.optional(v.boolean()),
  },
  returns: v.object({ conversationId: v.id("comma_conversations"), draftId: v.id("comma_drafts"), replaced: v.boolean() }),
  handler: async (ctx, { text, note, attachments = [], force, ...to }) => {
    if (!text.trim() && attachments.length === 0) throw new Error("A draft needs text or an attachment");
    const conversationId = await requireConversation(ctx, to);
    if (attachments.length > 0) assertDraftAttachmentsSupported((await ctx.db.get(conversationId))!);
    const written = await writeAgentDraft(ctx, conversationId, { text, note, attachments: await recordedAttachments(ctx, attachments), force });
    if (!written.ok) {
      if (written.reason === "user_draft") {
        throw new Error("The conversation has an unsent draft the user wrote. Pass force to replace it.");
      }
      throw new Error(`The conversation already has a pending agent draft${written.existingNote ? ` (${written.existingNote})` : ""}. Coordinate with its owner or pass force to replace it.`);
    }
    return { conversationId, draftId: written.draftId, replaced: written.replaced };
  },
});

async function requireConversation(ctx: QueryCtx, to: ConversationRef): Promise<Id<"comma_conversations">> {
  const conversation = await findConversation(ctx, to);
  if (!conversation) throw new Error(`No conversation for ${to.conversationId ?? to.chatGuid ?? to.address}`);
  return conversation._id;
}

/** prepareDraft's recipient check, run by the CLI before it uploads anything. */
export const resolveDraftTarget = internalQuery({
  args: { conversationId: v.optional(v.id("comma_conversations")), chatGuid: v.optional(v.string()), address: v.optional(v.string()) },
  returns: v.id("comma_conversations"),
  handler: async (ctx, to) => await requireConversation(ctx, to),
});

/** The composer attachment for each upload recorded by recordUpload, so sendAttachment accepts it. */
export async function recordedAttachments(ctx: QueryCtx, storageIds: Id<"_storage">[]): Promise<DraftAttachment[]> {
  const stored = [];
  for (const storageId of storageIds) {
    const upload = await ctx.db.query("comma_uploads").withIndex("by_storageId", (q) => q.eq("storageId", storageId)).unique();
    if (!upload) throw new Error(`Attachment ${storageId} was not stored through storeAttachment`);
    stored.push({ storageId, filename: upload.filename, mimeType: upload.mimeType, size: upload.totalBytes });
  }
  return stored;
}

const BOT_ITEM_PREFIX = /\b([A-Z][A-Z0-9]{1,9})-\d+\b/;

/** Identifies who owns an agent draft: its in-app agent chat, or a bot item-ID prefix in its note (e.g. PLUTO-12 -> bot:PLUTO). */
export function draftOwner(note?: string, agentChatId?: Id<"comma_agent_chats">): string | null {
  if (agentChatId) return `agent:${agentChatId}`;
  const match = note ? BOT_ITEM_PREFIX.exec(note) : null;
  return match ? `bot:${match[1]}` : null;
}

export type WriteAgentDraftResult =
  | { ok: true; draftId: Id<"comma_drafts">; replaced: boolean }
  | { ok: false; reason: "user_draft" }
  | { ok: false; reason: "agent_draft"; existingNote?: string };

/**
 * Writes an agent draft into the composer. Replaces an unowned or same-owner agent draft, but
 * never a user draft or another owner's pending agent draft unless forced; rejected writes change
 * nothing and return `{ ok: false, reason }`. chatId names the agent chat that wrote it; a draft
 * from the CLI has none.
 */
export async function writeAgentDraft(ctx: MutationCtx, conversationId: Id<"comma_conversations">, { text, note, attachments, force, chatId }: {
  text: string; note?: string; attachments: DraftAttachment[]; force?: boolean; chatId?: Id<"comma_agent_chats">;
}): Promise<WriteAgentDraftResult> {
  if (attachments.length > 0) {
    const conversation = await ctx.db.get(conversationId);
    if (conversation) assertDraftAttachmentsSupported(conversation);
  }
  const existing = await draftFor(ctx, conversationId);
  const hasContent = existing !== null && (existing.text.trim().length > 0 || (existing.attachments?.length ?? 0) > 0);
  if (hasContent && !force) {
    if (existing.source !== "agent") return { ok: false, reason: "user_draft" };
    const existingOwner = draftOwner(existing.note, existing.agentChatId);
    const nextOwner = draftOwner(note, chatId);
    if (existingOwner !== null && existingOwner !== nextOwner) {
      return { ok: false, reason: "agent_draft", ...(existing.note !== undefined ? { existingNote: existing.note } : {}) };
    }
  }
  const fields = {
    text, updatedAt: Date.now(), source: "agent" as const, note, attachments: attachments.length ? attachments : undefined,
    agentChatId: chatId, gmailTarget: undefined,
  };
  if (existing) await ctx.db.patch(existing._id, fields);
  const draftId = existing?._id ?? await ctx.db.insert("comma_drafts", { conversationId, ...fields });
  return { ok: true, draftId, replaced: existing !== null };
}

/** Large files skip base64: the CLI posts bytes to this URL, then records the upload. */
export const generateUploadUrl = internalMutation({
  args: {},
  returns: v.string(),
  handler: async (ctx) => await ctx.storage.generateUploadUrl(),
});

/** Finalizes stored bytes the way the composer's finalizeUpload does, so sendAttachment accepts them. */
export const recordUpload = internalMutation({
  args: { storageId: v.id("_storage"), filename: v.string(), mimeType: v.string() },
  returns: v.object({ storageId: v.id("_storage"), size: v.number() }),
  handler: async (ctx, upload) => await recordUploadRow(ctx, upload),
});

export async function recordUploadRow(ctx: MutationCtx, upload: { storageId: Id<"_storage">; filename: string; mimeType: string }) {
  if (!upload.filename.trim() || !upload.mimeType.trim()) throw new Error("Filename and MIME type are required");
  const stored = await ctx.db.system.get(upload.storageId);
  if (!stored || stored.size === 0) throw new Error("Stored file is missing or empty");
  const existing = await ctx.db.query("comma_uploads").withIndex("by_storageId", (q) => q.eq("storageId", upload.storageId)).first();
  if (!existing) await ctx.db.insert("comma_uploads", { ...upload, totalBytes: stored.size, createdAt: Date.now() });
  return { storageId: upload.storageId, size: stored.size };
}

/** Stores an agent's attachment bytes and finalizes the upload the way the composer's upload does. */
export const storeAttachment = internalAction({
  args: { filename: v.string(), mimeType: v.string(), base64: v.string() },
  returns: v.object({ storageId: v.id("_storage"), size: v.number() }),
  handler: async (ctx, { filename, mimeType, base64 }) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    if (bytes.length === 0) throw new Error("Attachment is empty");
    const storageId = await ctx.storage.store(new Blob([bytes], { type: mimeType }));
    return await ctx.runMutation(internal.comma.drafts.recordUpload, { storageId, filename, mimeType });
  },
});

export const listAgentDrafts = internalQuery({
  args: {},
  returns: v.array(draftListItem),
  handler: async (ctx) => {
    const drafts = await ctx.db.query("comma_drafts").withIndex("by_updatedAt").order("desc").take(500);
    return drafts.filter((d) => d.source === "agent").map((d) => ({
      conversationId: d.conversationId, text: d.text, updatedAt: d.updatedAt, source: "agent" as const,
      ...(d.note !== undefined ? { note: d.note } : {}), attachmentCount: d.attachments?.length ?? 0,
    }));
  },
});

/** Agent housekeeping. Deletes only agent drafts, with their never-sent attachment bytes. */
export const deleteAgentDraft = internalMutation({
  args: { conversationId: v.id("comma_conversations") },
  returns: v.boolean(),
  handler: async (ctx, { conversationId }) => {
    const draft = await draftFor(ctx, conversationId);
    if (draft?.source !== "agent") return false;
    for (const { storageId } of draft.attachments ?? []) {
      const upload = await ctx.db.query("comma_uploads").withIndex("by_storageId", (q) => q.eq("storageId", storageId)).unique();
      if (upload?.commandId) continue;
      if (upload) await ctx.db.delete(upload._id);
      await ctx.storage.delete(storageId);
    }
    await ctx.db.delete(draft._id);
    return true;
  },
});
