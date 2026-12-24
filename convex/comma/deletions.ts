import { v } from "convex/values";

import { internalMutation } from "./changeLog";
import { choosePrimary } from "./conversationIdentity";
import { findAlias, findMessage } from "./conversationLookup";
import { isPreviewable, messageImessage, scopeOf } from "./messageShape";

const phases = [
  "messages", "reactions", "attachments", "scheduled", "suggestions", "events", "state", "drafts", "presence",
  "agentChats", "talkItems", "chatCrm", "tags", "eventLinks", "finalize",
] as const;
const phase = v.union(...phases.map((name) => v.literal(name)));

export const deleteChat = internalMutation({
  args: { chatGuid: v.string(), phase: v.optional(phase), cursor: v.optional(v.string()) },
  returns: v.object({ done: v.boolean(), phase: v.optional(phase), cursor: v.optional(v.string()) }),
  handler: async (ctx, args) => {
    // The bridge deletes a chat by its iMessage GUID alone.
    const alias = await findAlias(ctx, { platform: "imessage", accountId: null }, args.chatGuid);
    if (!alias) return { done: true };
    const scope = scopeOf(alias);
    const conversationId = alias.conversationId;
    const aliases = await ctx.db.query("comma_chat_aliases")
      .withIndex("by_conversationId", (q) => q.eq("conversationId", conversationId)).collect();
    const siblings = aliases.filter((row) => row.chatGuid !== args.chatGuid);
    const current = args.phase ?? "messages";
    const pagination = { numItems: 100, cursor: args.cursor ?? null };
    const next = (page: { isDone: boolean; continueCursor: string }) => page.isDone
      ? { done: false, phase: phases[phases.indexOf(current) + 1]! }
      : { done: false, phase: current, cursor: page.continueCursor };
    const messageExists = async (guid: string) => Boolean(await findMessage(ctx, scope, guid));

    if (current === "messages") {
      const page = await ctx.db.query("comma_messages")
        .withIndex("by_conversation_date", (q) => q.eq("conversationId", conversationId)).paginate(pagination);
      for (const row of page.page) {
        if (!siblings.length || messageImessage(row)?.chatGuid === args.chatGuid) await ctx.db.delete(row._id);
      }
      return next(page);
    }
    if (current === "reactions") {
      // ponytail: a surviving sibling keeps the reactions of the deleted chat's messages; they have no target to show on.
      if (siblings.length) return next({ isDone: true, continueCursor: "" });
      const page = await ctx.db.query("comma_reactions")
        .withIndex("by_conversationId", (q) => q.eq("conversationId", conversationId)).paginate(pagination);
      for (const row of page.page) await ctx.db.delete(row._id);
      return next(page);
    }
    if (current === "attachments") {
      const page = await ctx.db.query("comma_attachments")
        .withIndex("by_conversationId", (q) => q.eq("conversationId", conversationId)).paginate(pagination);
      for (const row of page.page) {
        if (!siblings.length || !await messageExists(row.messageGuid)) await ctx.db.delete(row._id);
      }
      return next(page);
    }
    if (current === "scheduled") {
      const page = await ctx.db.query("comma_scheduled").paginate(pagination);
      for (const row of page.page) {
        if (row.conversationId === conversationId && (!siblings.length || row.chatGuid === args.chatGuid)) await ctx.db.delete(row._id);
      }
      return next(page);
    }
    if (current === "suggestions" || current === "events") {
      const table = current === "suggestions" ? "comma_suggestions" : "comma_triage_events";
      const page = await ctx.db.query(table).withIndex("by_conversationId", (q) => q.eq("conversationId", conversationId)).paginate(pagination);
      for (const row of page.page) {
        const guid = "anchorGuid" in row ? row.anchorGuid : row.messageGuid;
        if (!siblings.length || !await messageExists(guid)) await ctx.db.delete(row._id);
      }
      return next(page);
    }
    if (current === "state" || current === "drafts" || current === "presence") {
      const table = current === "state" ? "comma_conversation_state" : current === "drafts" ? "comma_drafts" : "comma_presence";
      const page = await ctx.db.query(table).withIndex("by_conversationId", (q) => q.eq("conversationId", conversationId)).paginate(pagination);
      for (const row of page.page) {
        if (!siblings.length) await ctx.db.delete(row._id);
        else if ("pinned" in row) await ctx.db.patch(row._id, {
          ...(row.dismissedUnrespondedGuid && !await messageExists(row.dismissedUnrespondedGuid) ? { dismissedUnrespondedGuid: undefined } : {}),
          ...(row.dismissedWaitingGuid && !await messageExists(row.dismissedWaitingGuid) ? { dismissedWaitingGuid: undefined } : {}),
        });
      }
      return next(page);
    }

    if (current === "agentChats") {
      if (siblings.length) return next({ isDone: true, continueCursor: "" });
      const chat = await ctx.db.query("comma_agent_chats")
        .withIndex("by_conversationId", (q) => q.eq("conversationId", conversationId)).first();
      if (!chat) return next({ isDone: true, continueCursor: "" });
      // Delete pending/taken commands BEFORE deleting the chat so pendingAgentCommands never sees an orphaned command.
      const commands = await ctx.db.query("comma_agent_commands")
        .withIndex("by_chatId", (q) => q.eq("chatId", chat._id)).take(100);
      for (const row of commands) await ctx.db.delete(row._id);
      if (commands.length === 100) return { done: false, phase: "agentChats" as const };
      const items = await ctx.db.query("comma_agent_items")
        .withIndex("by_chat_ordinal", (q) => q.eq("chatId", chat._id)).take(100);
      for (const row of items) await ctx.db.delete(row._id);
      if (items.length === 100) return { done: false, phase: "agentChats" as const };
      await ctx.db.delete(chat._id);
      return { done: false, phase: "agentChats" as const };
    }
    if (current === "talkItems") {
      if (siblings.length) return next({ isDone: true, continueCursor: "" });
      const page = await ctx.db.query("comma_talk_items")
        .withIndex("by_conversationId", (q) => q.eq("conversationId", conversationId)).paginate(pagination);
      for (const row of page.page) await ctx.db.delete(row._id);
      return next(page);
    }
    if (current === "chatCrm" || current === "tags" || current === "eventLinks") {
      if (siblings.length) return next({ isDone: true, continueCursor: "" });
      const table = current === "chatCrm" ? "chat_crm" : current === "tags" ? "tags" : "event_links";
      const page = await ctx.db.query(table)
        .withIndex("by_conversation", (q) => q.eq("conversation_id", conversationId)).paginate(pagination);
      for (const row of page.page) await ctx.db.delete(row._id);
      if (page.isDone) {
        if (table === "chat_crm") {
          for (const row of await ctx.db.query("chat_crm").withIndex("by_chat_guid", (q) => q.eq("chat_guid", args.chatGuid)).collect()) {
            if (!row.conversation_id) await ctx.db.delete(row._id);
          }
        } else {
          for (const row of await ctx.db.query(table).withIndex("by_chat", (q) => q.eq("chat_guid", args.chatGuid)).collect()) {
            if (!row.conversation_id) await ctx.db.delete(row._id);
          }
        }
      }
      return next(page);
    }

    const conversation = await ctx.db.get(conversationId);
    await ctx.db.delete(alias._id);
    if (!conversation) return { done: true };
    if (!siblings.length) {
      await ctx.db.delete(conversationId);
      return { done: true };
    }
    // Only a visible surviving message can become the conversation preview.
    const history = ctx.db.query("comma_messages")
      .withIndex("by_conversation_date", (q) => q.eq("conversationId", conversationId)).order("desc");
    let newest = null;
    for await (const row of history) {
      if (isPreviewable(row)) { newest = row; break; }
    }
    const primaryChatGuid = (newest && messageImessage(newest)?.chatGuid) ?? choosePrimary(siblings.map((row) => ({ chatGuid: row.chatGuid, lastMessageAt: 0 })));
    await ctx.db.patch(conversationId, {
      primaryChatGuid, chatGuids: siblings.map((row) => row.chatGuid).sort(),
      lastMessage: newest ? { guid: newest.guid, text: newest.text, dateCreated: newest.dateCreated,
        isFromMe: newest.isFromMe, senderName: newest.sender?.name ?? null, hasAttachments: newest.attachmentGuids.length > 0,
        ...(newest.mentionsMe ? { mentionsMe: true } : {}) } : undefined,
      lastMessageAt: newest?.dateCreated ?? 0, updatedAt: Date.now(),
    });
    return { done: true };
  },
});
