import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v } from "convex/values";

import type { Id } from "../_generated/dataModel";
import { query, type QueryCtx } from "../_generated/server";
import { assertAllowed } from "../_lib/authed";
import {
  draftListItem,
  draftView,
  platform as platformValidator,
  scheduledDoc,
  suggestionDoc,
  syncStateDoc,
  type CommaMessageDoc,
  type CommaPlatform,
} from "../schema/comma/validators";

import { soleAccountScope } from "./accountScope";
import { findByChatGuid } from "./conversationLookup";
import { conversationView } from "./conversationView";
import {
  conversationById,
  conversationsPage,
  emailThreadsPage,
  listReader,
  messageRead,
  messagesPage,
  messageView,
  withConversationState,
  withSenderNames,
} from "./views";

export { conversationView };

export const listConversations = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(conversationView),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    return await conversationsPage(ctx, args.paginationOpts);
  },
});

/** The Mail workspace: email threads in the inbox, newest first. Its People lens is a filter over these on the client. */
export const listEmailThreads = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(conversationView),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    return await emailThreadsPage(ctx, args.paginationOpts);
  },
});

/** A deep link's id is a string: one that is not a conversation id reads as no conversation, not a validator error. */
export const getConversation = query({
  args: { conversationId: v.string() },
  returns: v.union(conversationView, v.null()),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    return await conversationById(ctx, args.conversationId);
  },
});

export const listMessages = query({
  args: {
    conversationId: v.string(),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(messageView),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    return await messagesPage(ctx, args.conversationId, args.paginationOpts);
  },
});

export const searchMessages = query({
  args: {
    query: v.string(),
    conversationId: v.optional(v.id("comma_conversations")),
    from: v.optional(v.union(v.literal("me"), v.literal("them"))),
    platform: v.optional(platformValidator),
    /** Every platform but this one: the Messages sidebar leaves Gmail to Mail. */
    exceptPlatform: v.optional(platformValidator),
  },
  returns: v.array(messageRead),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    const read = listReader(ctx);
    return await Promise.all((await searchMessageRows(ctx, args)).map((message) => withSenderNames(ctx, message, read)));
  },
});

/** Associated messages are filtered after the search: rows written since the side object carry no isTapback to match. */
export async function searchMessageRows(ctx: QueryCtx, args: {
  query: string; conversationId?: Id<"comma_conversations">; from?: "me" | "them"; platform?: CommaPlatform; exceptPlatform?: CommaPlatform;
}): Promise<CommaMessageDoc[]> {
  return await ctx.db
    .query("comma_messages")
    .withSearchIndex("search_text", (q) => {
      let search = q.search("text", args.query).eq("retracted", false);
      if (args.conversationId) search = search.eq("conversationId", args.conversationId);
      if (args.from) search = search.eq("isFromMe", args.from === "me");
      // Messages from before platforms carry none and are all iMessage's, so iMessage filters by leaving the others out.
      if (args.platform && args.platform !== "imessage") search = search.eq("platform", args.platform);
      return search;
    })
    .filter((q) => q.and(q.neq(q.field("isTapback"), true), q.neq(q.field("imessage.isAssociatedMessage"), true),
      args.platform === "imessage" ? q.and(q.neq(q.field("platform"), "slack"), q.neq(q.field("platform"), "gmail")) : true,
      args.exceptPlatform ? q.neq(q.field("platform"), args.exceptPlatform) : true))
    .take(50);
}

export const resolveChat = query({
  args: { chatGuid: v.string() },
  returns: v.union(conversationView, v.null()),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    const conversation = await findByChatGuid(ctx, await soleAccountScope(ctx, "imessage"), args.chatGuid);
    return conversation ? await withConversationState(ctx, conversation) : null;
  },
});

export const listScheduled = query({
  args: {},
  returns: v.array(scheduledDoc),
  handler: async (ctx) => {
    await assertAllowed(ctx);
    return await ctx.db.query("comma_scheduled").withIndex("by_sendAt").order("asc").take(100);
  },
});

export const getDraft = query({
  args: { conversationId: v.id("comma_conversations") },
  returns: v.union(draftView, v.null()),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    const draft = await ctx.db
      .query("comma_drafts")
      .withIndex("by_conversationId", (q) => q.eq("conversationId", args.conversationId))
      .unique();
    if (!draft) return null;
    const { attachments, ...rest } = draft;
    if (!attachments) return rest;
    return { ...rest, attachments: await Promise.all(attachments.map(async (a) => ({ ...a, url: await ctx.storage.getUrl(a.storageId) }))) };
  },
});

/** The Drafts lens: every conversation with something in its composer, newest first. */
export const listDrafts = query({
  args: {},
  returns: v.array(draftListItem),
  handler: async (ctx) => {
    await assertAllowed(ctx);
    // ponytail: newest 200 drafts; paginate if a larger backlog ever matters.
    const drafts = await ctx.db.query("comma_drafts").withIndex("by_updatedAt").order("desc").take(200);
    return drafts.map((d) => ({
      conversationId: d.conversationId, text: d.text, updatedAt: d.updatedAt, source: d.source ?? "user",
      ...(d.note !== undefined ? { note: d.note } : {}), attachmentCount: d.attachments?.length ?? 0,
    }));
  },
});

export const syncStatus = query({
  args: {},
  returns: v.array(syncStateDoc),
  handler: async (ctx) => {
    await assertAllowed(ctx);
    return await ctx.db.query("comma_sync_state").withIndex("by_key").take(100);
  },
});

export const getSuggestions = query({
  args: { conversationId: v.id("comma_conversations") },
  returns: v.union(suggestionDoc, v.null()),
  handler: async (ctx, args) => {
    await assertAllowed(ctx);
    const shelves = await ctx.db
      .query("comma_suggestions")
      .withIndex("by_conversationId", (q) => q.eq("conversationId", args.conversationId))
      .collect();
    if (!shelves.length) return null;
    const opus = shelves.filter((row) => (row.model ?? "opus") === "opus").sort((a, b) => b.createdAt - a.createdAt)[0];
    return opus ?? shelves.sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
  },
});
