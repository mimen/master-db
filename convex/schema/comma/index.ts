import { defineTable } from "convex/server";
import { v } from "convex/values";

import {
  accountFields,
  agentBridgeStateFields,
  agentChatFields,
  agentCommandFields,
  agentItemFields,
  attachmentFields,
  presenceFields,
  executorStatusFields,
  legacyBridgeStateFields,
  uploadFields,
  chatAliasFields,
  conversationFields,
  conversationStateFields,
  draftFields,
  talkItemFields,
  messageRowFields,
  oauthStateFields,
  slackEventFields,
  outboxFields,
  reactionFields,
  scheduledFields,
  suggestionFields,
  syncStateFields,
  todayQueueFields,
  personSummaryFields,
  triageEventFields,
} from "./validators";

export const comma_accounts = defineTable(accountFields).index("by_platform_externalId", ["platform", "externalId"]);
export const comma_oauth_states = defineTable(oauthStateFields).index("by_state", ["state"]);
export const comma_slack_events = defineTable(slackEventFields).index("by_eventId", ["eventId"]).index("by_receivedAt", ["receivedAt"]);

export const comma_conversations = defineTable(conversationFields)
  .index("by_platform_account_key", ["platform", "accountId", "conversationKey"])
  /** Finds rows written before accounts; drop after the accounts backfill. */
  .index("by_platform_conversationKey", ["platform", "conversationKey"])
  .index("by_lastMessageAt", ["lastMessageAt"])
  /** An account's conversations, newest last: the Slack backstop's active ones. */
  .index("by_platform_account_lastMessageAt", ["platform", "accountId", "lastMessageAt"])
  /** The Messages list: every conversation it can show, newest first. */
  .index("by_unlisted_lastMessageAt", ["unlisted", "lastMessageAt"])
  /** The Mail workspace's list: email threads in the inbox, newest first. */
  .index("by_gmailInbox_lastMessageAt", ["gmail.inInbox", "lastMessageAt"])
  .index("by_unreadCount", ["unread.count"]);

export const comma_chat_aliases = defineTable(chatAliasFields)
  .index("by_chatGuid", ["chatGuid"])
  .index("by_conversationId", ["conversationId"]);

export const comma_messages = defineTable(messageRowFields)
  .index("by_platform_account_guid", ["platform", "accountId", "guid"])
  /** Finds rows written before accounts; drop after the accounts backfill. */
  .index("by_guid", ["guid"])
  .index("by_conversation_date", ["conversationId", "dateCreated"])
  .index("by_conversation_author_date", ["conversationId", "isFromMe", "dateCreated"])
  .index("by_sender_conversation_date", ["sender.address", "conversationId", "dateCreated"])
  .index("by_clientKey", ["clientKey"])
  /** An account's sent messages, newest last, for the reply voice. */
  .index("by_platform_account_fromMe_date", ["platform", "accountId", "isFromMe", "dateCreated"])
  .searchIndex("search_text", {
    searchField: "text",
    filterFields: ["conversationId", "isTapback", "retracted", "isFromMe", "platform"],
  });

export const comma_reactions = defineTable(reactionFields)
  .index("by_targetKey", ["targetKey"])
  .index("by_conversationId", ["conversationId"]);

export const comma_attachments = defineTable(attachmentFields)
  .index("by_guid", ["guid"])
  .index("by_messageGuid", ["messageGuid"])
  .index("by_conversationId", ["conversationId"]);

export const comma_conversation_state = defineTable(conversationStateFields)
  .index("by_conversationId", ["conversationId"])
  .index("by_snoozeUntil", ["snooze.until"]);

export const comma_triage_events = defineTable(triageEventFields)
  .index("by_clearedAt", ["clearedAt"])
  .index("by_conversationId", ["conversationId"])
  .index("by_conversation_message", ["conversationId", "messageGuid"]);

export const comma_outbox = defineTable({
  ...outboxFields,
  /** When a send whose answer was lost turned up in Slack or Gmail, so a second try at it is answered with this one. Only sent rows have it. */
  foundAt: v.optional(v.number()),
})
  .index("by_clientKey", ["clientKey"])
  .index("by_status_createdAt", ["status", "createdAt"])
  .index("by_lane_status_createdAt", ["lane", "status", "createdAt"])
  .index("by_conversation_createdAt", ["conversationId", "createdAt"])
  .index("by_resultGuid", ["resultGuid"]);

export const comma_drafts = defineTable(draftFields).index("by_conversationId", ["conversationId"]).index("by_updatedAt", ["updatedAt"]);

export const comma_talk_items = defineTable(talkItemFields)
  .index("by_bot_itemId", ["bot", "itemId"])
  .index("by_personId", ["personId"])
  .index("by_person_doneAt", ["personId", "doneAt"])
  .index("by_conversationId", ["conversationId"])
  .index("by_conversation_doneAt", ["conversationId", "doneAt"])
  .index("by_doneAt", ["doneAt"]);

export const comma_scheduled = defineTable(scheduledFields)
  .index("by_bbId", ["bbId"])
  .index("by_sendAt", ["sendAt"]);

export const comma_suggestions = defineTable(suggestionFields)
  .index("by_conversationId", ["conversationId"])
  .index("by_conversation_model", ["conversationId", "model"]);

export const comma_sync_state = defineTable(syncStateFields).index("by_key", ["key"]).index("by_account_key", ["accountId", "key"]);

export const comma_presence = defineTable(presenceFields).index("by_conversationId", ["conversationId"]);
export const comma_bridge_state = defineTable(v.union(v.object(executorStatusFields), v.object(legacyBridgeStateFields), v.object(agentBridgeStateFields)))
  .index("by_key", ["key"]);
export const comma_uploads = defineTable(uploadFields).index("by_storageId", ["storageId"]);

export const comma_agent_chats = defineTable(agentChatFields)
  .index("by_conversationId", ["conversationId"])
  .index("by_settledAt", ["settledAt"])
  .index("by_state", ["state"]);
export const comma_agent_items = defineTable(agentItemFields)
  .index("by_chat_ordinal", ["chatId", "ordinal"])
  .index("by_chat_key", ["chatId", "key"])
  .index("by_key", ["key"]);
export const comma_agent_commands = defineTable(agentCommandFields)
  .index("by_status_createdAt", ["status", "createdAt"])
  .index("by_chatId", ["chatId"]);

export const comma_today_queue = defineTable(todayQueueFields).index("by_day", ["day"]);

export const comma_person_summaries = defineTable(personSummaryFields).index("by_personId", ["personId"]);

/*
 * The change log a device follows to keep its copy of Comma; convex/comma/changeLog.ts writes it and copy.ts reads it.
 * `seq` counts a shard's log lines without gaps, and `floor` is the newest line already trimmed.
 */
export const comma_copy_heads = defineTable({ shard: v.number(), seq: v.number(), floor: v.number() }).index("by_shard", ["shard"]);
export const comma_copy_log = defineTable({
  shard: v.number(),
  seq: v.number(),
  /** The rows one mutation wrote. The rows themselves are read when a device asks, so a line never goes stale. */
  changes: v.array(v.object({ table: v.string(), id: v.string(), deleted: v.optional(v.literal(true)) })),
}).index("by_shard_seq", ["shard", "seq"]);
/** One row. Raising `version` makes every device throw its copy away and fill again. */
export const comma_copy_control = defineTable({ version: v.number() });
