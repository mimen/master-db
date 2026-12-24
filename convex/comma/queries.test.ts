import { makeFunctionReference, type ApiFromModules, type FunctionArgs, type FunctionReturnType } from "convex/server";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { ALLOWED_EMAIL } from "../_lib/authed";
import schema from "../schema";

import { ensureAccount } from "./accounts";
import { IMESSAGE_ACCOUNT } from "./conversationIdentity";
import { expandFlags } from "./conversationView";
import { listConversations, type searchMessages } from "./queries";
import { messageKey } from "./reactions";
import { commaModules } from "./testModules.vitest";

const paginationOpts = { numItems: 2, cursor: null };

function conversation(key: string, date: number): Omit<Doc<"comma_conversations">, "_id" | "_creationTime"> {
  return {
    conversationKey: `dm:${key}`,
    primaryChatGuid: `iMessage;-;${key}`,
    chatGuids: [`iMessage;-;${key}`],
    displayName: key,
    isGroup: false,
    participants: [{ address: key, name: null }],
    lastMessage: {
      guid: `last-${key}`,
      text: "Hello",
      dateCreated: date,
      isFromMe: false,
      senderName: key,
      hasAttachments: false,
    },
    lastMessageAt: date,
    isSpam: false,
    hasGroupPhoto: false,
    updatedAt: date,
  };
}

function message(conversationId: Id<"comma_conversations">, guid: string, date: number): Omit<Doc<"comma_messages">, "_id" | "_creationTime"> {
  return {
    conversationId,
    guid,
    chatGuid: "iMessage;-;one",
    dateCreated: date,
    isFromMe: false,
    text: "Hello comet",
    service: "iMessage",
    error: 0,
    edited: false,
    retracted: false,
    isTapback: false,
    reactions: [],
    isGroupEvent: false,
    mentions: [],
    attachmentGuids: [],
    sourceVersion: 1,
  };
}

function authed() {
  return convexTest(schema, commaModules).withIdentity({ email: ALLOWED_EMAIL });
}

describe("Comma read queries", () => {
  test("empty conversations do not consume sidebar page slots", async () => {
    const t = authed();
    await t.run(async (ctx) => {
      await ctx.db.insert("comma_conversations", { ...conversation("empty-newest", 100), lastMessage: undefined });
      await ctx.db.insert("comma_conversations", conversation("visible", 10));
      await ctx.db.insert("comma_conversations", { ...conversation("empty-oldest", 0), lastMessage: undefined });
    });
    const result = await t.query(api.comma.queries.listConversations, { paginationOpts });
    expect(result.page.map((row) => row.displayName)).toEqual(["visible"]);
    expect(result.isDone).toBe(true);
  });
  test("a conversation with no iMessage chats lists beside iMessage's unchanged", async () => {
    const t = authed();
    await t.run(async (ctx) => {
      const { primaryChatGuid: _p, chatGuids: _c, hasGroupPhoto: _h, ...chatless } = conversation("chatless", 20);
      await ctx.db.insert("comma_conversations", chatless);
      await ctx.db.insert("comma_conversations", conversation("imessage", 10));
    });
    const result = await t.query(api.comma.queries.listConversations, { paginationOpts });
    expect(result.page.map((row) => [row.displayName, row.primaryChatGuid])).toEqual([
      ["chatless", undefined], ["imessage", "iMessage;-;imessage"],
    ]);
  });
  test("conversation queries reject unauthenticated callers", async () => {
    const t = convexTest(schema, commaModules);
    const id = await t.run((ctx) => ctx.db.insert("comma_conversations", conversation("one", 1)));
    await expect(t.query(api.comma.queries.listConversations, { paginationOpts })).rejects.toThrow("Unauthorized");
    await expect(t.query(api.comma.queries.getConversation, { conversationId: id })).rejects.toThrow("Unauthorized");
    await expect(t.query(api.comma.queries.resolveChat, { chatGuid: "one" })).rejects.toThrow("Unauthorized");
  });

  test("message queries reject unauthenticated callers", async () => {
    const t = convexTest(schema, commaModules);
    const id = await t.run((ctx) => ctx.db.insert("comma_conversations", conversation("one", 1)));
    await expect(t.query(api.comma.queries.listMessages, { conversationId: id, paginationOpts })).rejects.toThrow("Unauthorized");
    await expect(t.query(api.comma.queries.searchMessages, { query: "comet" })).rejects.toThrow("Unauthorized");
  });

  test("paginates visible messages newest first within one conversation", async () => {
    const t = authed();
    const id = await t.run(async (ctx) => {
      const id = await ctx.db.insert("comma_conversations", conversation("one", 1));
      const other = await ctx.db.insert("comma_conversations", conversation("other", 1));
      await ctx.db.insert("comma_messages", message(id, "oldest", 1));
      await ctx.db.insert("comma_messages", message(id, "middle", 2));
      await ctx.db.insert("comma_messages", { ...message(id, "retracted", 3), retracted: true });
      await ctx.db.insert("comma_messages", message(id, "newest", 4));
      await ctx.db.insert("comma_messages", { ...message(id, "tapback", 5), isTapback: true });
      await ctx.db.insert("comma_messages", message(other, "other-chat", 6));
      return id;
    });
    const first = await t.query(api.comma.queries.listMessages, { conversationId: id, paginationOpts });
    expect(first.page.map((row) => row.guid)).toEqual(["newest", "middle"]);
    expect(first.page.map((row) => row.attachments)).toEqual([[], []]);
    expect(first.isDone).toBe(false);
    const second = await t.query(api.comma.queries.listMessages, {
      conversationId: id,
      paginationOpts: { ...paginationOpts, cursor: first.continueCursor },
    });
    expect(second.page.map((row) => row.guid)).toEqual(["oldest"]);
    expect(second.isDone).toBe(true);
  });

  test("joins only the message's attachments and resolves stored URLs", async () => {
    const t = authed();
    const seeded = await t.run(async (ctx) => {
      const id = await ctx.db.insert("comma_conversations", conversation("one", 1));
      await ctx.db.insert("comma_messages", message(id, "photo-message", 1));
      const thumb = await ctx.storage.store(new Blob(["thumbnail"]));
      const original = await ctx.storage.store(new Blob(["original"]));
      const attachment = {
        conversationId: id,
        messageGuid: "photo-message",
        isSticker: false,
        hideAttachment: false,
        isOnDisk: true,
        sourceVersion: 1,
      };
      await ctx.db.insert("comma_attachments", { ...attachment, guid: "photo", filename: "photo.jpg", thumbStorageId: thumb, originalStorageId: original });
      await ctx.db.insert("comma_attachments", { ...attachment, guid: "not-uploaded" });
      await ctx.db.insert("comma_attachments", { ...attachment, guid: "unrelated", messageGuid: "other-message" });
      return { id, thumbUrl: await ctx.storage.getUrl(thumb), originalUrl: await ctx.storage.getUrl(original) };
    });
    const result = await t.query(api.comma.queries.listMessages, { conversationId: seeded.id, paginationOpts });
    expect(result.page[0].attachments.map((row) => row.guid)).toEqual(["photo", "not-uploaded"]);
    expect(seeded.thumbUrl).toBeTypeOf("string");
    expect(seeded.originalUrl).toBeTypeOf("string");
    expect(result.page[0].attachments[0]).toMatchObject({ filename: "photo.jpg", thumbUrl: seeded.thumbUrl, originalUrl: seeded.originalUrl });
    expect(result.page[0].attachments[1]).toMatchObject({ thumbUrl: null, originalUrl: null });
  });

  test("search excludes tapbacks and tombstones and supports a conversation filter", async () => {
    const t = authed();
    const id = await t.run(async (ctx) => {
      const id = await ctx.db.insert("comma_conversations", conversation("one", 1));
      const other = await ctx.db.insert("comma_conversations", conversation("other", 1));
      await ctx.db.insert("comma_messages", message(id, "match", 1));
      await ctx.db.insert("comma_messages", message(other, "other-match", 2));
      await ctx.db.insert("comma_messages", { ...message(id, "reaction", 3), isTapback: true });
      await ctx.db.insert("comma_messages", { ...message(id, "tombstone", 4), retracted: true });
      await ctx.db.insert("comma_messages", { ...message(id, "unmatched", 5), text: "Goodbye" });
      return id;
    });
    const global = await t.query(api.comma.queries.searchMessages, { query: "comet" });
    expect(global.map((row) => row.guid).sort()).toEqual(["match", "other-match"]);
    const scoped = await t.query(api.comma.queries.searchMessages, { query: "comet", conversationId: id });
    expect(scoped.map((row) => row.guid)).toEqual(["match"]);
    expect(await t.query(api.comma.queries.searchMessages, { query: "missing" })).toEqual([]);
  });

  test("search filters by platform (iMessage, Slack, Gmail), a legacy row with none counting as iMessage", async () => {
    const t = authed();
    await t.run(async (ctx) => {
      const id = await ctx.db.insert("comma_conversations", conversation("one", 1));
      await ctx.db.insert("comma_messages", message(id, "legacy", 1));
      await ctx.db.insert("comma_messages", { ...message(id, "imessage", 2), platform: "imessage" as const });
      await ctx.db.insert("comma_messages", { ...message(id, "slack", 3), platform: "slack" as const });
      await ctx.db.insert("comma_messages", { ...message(id, "gmail", 4), platform: "gmail" as const });
    });
    const guids = async (platform?: "imessage" | "slack" | "gmail") =>
      (await t.query(api.comma.queries.searchMessages, { query: "comet", ...(platform ? { platform } : {}) })).map((row) => row.guid).sort();
    expect(await guids()).toEqual(["gmail", "imessage", "legacy", "slack"]);
    expect(await guids("slack")).toEqual(["slack"]);
    expect(await guids("gmail")).toEqual(["gmail"]);
    expect(await guids("imessage")).toEqual(["imessage", "legacy"]);
  });

  test("search can leave one platform out, so a busy mailbox never crowds the sidebar's 50 hits", async () => {
    const t = authed();
    await t.run(async (ctx) => {
      const id = await ctx.db.insert("comma_conversations", conversation("one", 1));
      for (let i = 0; i < 50; i++) await ctx.db.insert("comma_messages", { ...message(id, `gmail-${i}`, 10 + i), platform: "gmail" as const });
      await ctx.db.insert("comma_messages", { ...message(id, "imessage", 1), platform: "imessage" as const });
      await ctx.db.insert("comma_messages", { ...message(id, "slack", 2), platform: "slack" as const });
    });
    const hits = await t.query(api.comma.queries.searchMessages, { query: "comet", exceptPlatform: "gmail" });
    expect(hits.map((row) => row.guid).sort()).toEqual(["imessage", "slack"]);
  });

  test("sender search filters inside the full-text index before the limit", async () => {
    // Depends on isFromMe landing in search_text.filterFields on the sibling schema branch.
    const searchRef = makeFunctionReference("comma/queries:searchMessages") as ApiFromModules<{
      queries: { searchMessages: typeof searchMessages };
    }>["queries"]["searchMessages"];
    const t = authed();
    const id = await t.run(async (ctx) => {
      const id = await ctx.db.insert("comma_conversations", conversation("one", 1));
      for (let i = 0; i < 55; i++) await ctx.db.insert("comma_messages", message(id, "inbound-" + i, i));
      await ctx.db.insert("comma_messages", { ...message(id, "outgoing", 60), isFromMe: true });
      await ctx.db.insert("comma_messages", { ...message(id, "outgoing-tombstone", 61), isFromMe: true, retracted: true });
      return id;
    });
    expect((await t.query(searchRef, { query: "comet", conversationId: id, from: "me" })).map((row) => row.guid)).toEqual(["outgoing"]);
    const inbound = await t.query(searchRef, { query: "comet", from: "them" });
    expect(inbound).toHaveLength(50);
    expect(inbound.every((row) => !row.isFromMe)).toBe(true);
  });

  test("draft, scheduled and sync queries reject unauthenticated callers", async () => {
    const t = convexTest(schema, commaModules);
    const id = await t.run((ctx) => ctx.db.insert("comma_conversations", conversation("one", 1)));
    await expect(t.query(api.comma.queries.getDraft, { conversationId: id })).rejects.toThrow("Unauthorized");
    await expect(t.query(api.comma.queries.listScheduled, {})).rejects.toThrow("Unauthorized");
    await expect(t.query(api.comma.queries.syncStatus, {})).rejects.toThrow("Unauthorized");
  });

  test("gets only the requested conversation's draft or null", async () => {
    const t = authed();
    const seeded = await t.run(async (ctx) => {
      const id = await ctx.db.insert("comma_conversations", conversation("one", 1));
      const other = await ctx.db.insert("comma_conversations", conversation("other", 1));
      const draftId = await ctx.db.insert("comma_drafts", { conversationId: id, text: "See you soon", updatedAt: 7 });
      return { id, other, draftId };
    });
    expect(await t.query(api.comma.queries.getDraft, { conversationId: seeded.id })).toMatchObject({
      _id: seeded.draftId, conversationId: seeded.id, text: "See you soon", updatedAt: 7,
    });
    expect(await t.query(api.comma.queries.getDraft, { conversationId: seeded.other })).toBeNull();
  });

  test("lists scheduled mirror rows in send order including terminal statuses", async () => {
    const t = authed();
    expect(await t.query(api.comma.queries.listScheduled, {})).toEqual([]);
    await t.run(async (ctx) => {
      await ctx.db.insert("comma_scheduled", { bbId: 2, chatGuid: "SMS;-;one", text: "Later", sendAt: 20, status: "pending", updatedAt: 1 });
      await ctx.db.insert("comma_scheduled", { bbId: 1, chatGuid: "SMS;-;one", text: "Earlier", sendAt: 10, status: "complete", sentAt: 10, updatedAt: 1 });
    });
    const rows = await t.query(api.comma.queries.listScheduled, {});
    expect(rows.map((row) => ({ bbId: row.bbId, text: row.text, sendAt: row.sendAt, status: row.status }))).toEqual([
      { bbId: 1, text: "Earlier", sendAt: 10, status: "complete" },
      { bbId: 2, text: "Later", sendAt: 20, status: "pending" },
    ]);
  });

  test("reads sync checkpoints without dropping optional health fields", async () => {
    const t = authed();
    expect(await t.query(api.comma.queries.syncStatus, {})).toEqual([]);
    await t.run(async (ctx) => {
      await ctx.db.insert("comma_sync_state", { key: "reconcile", lastReconcileAt: 9, counts: { messages: 42 }, updatedAt: 9 });
      await ctx.db.insert("comma_sync_state", { key: "events", cursor: "cursor-7", lastEventAt: 7, updatedAt: 7 });
    });
    const rows = await t.query(api.comma.queries.syncStatus, {});
    expect(rows.map((row) => row.key)).toEqual(["events", "reconcile"]);
    expect(rows[0]).toMatchObject({ key: "events", cursor: "cursor-7", lastEventAt: 7, updatedAt: 7 });
    expect(rows[1]).toMatchObject({ key: "reconcile", lastReconcileAt: 9, counts: { messages: 42 }, updatedAt: 9 });
  });

  test("a conversation with no messages has no triage flags", async () => {
    const t = authed();
    const id = await t.run((ctx) => {
      const row = conversation("empty", 0);
      delete row.lastMessage;
      return ctx.db.insert("comma_conversations", row);
    });
    expect((await t.query(api.comma.queries.getConversation, { conversationId: id }))?.flags).toBeUndefined();
  });

  test("resolves an allowed user from the JWT subject", async () => {
    const t = convexTest(schema, commaModules);
    const userId = await t.run((ctx) => ctx.db.insert("users", { email: ALLOWED_EMAIL }));
    const result = await t.withIdentity({ subject: `${userId}|session` }).query(api.comma.queries.listConversations, { paginationOpts });
    expect(result.page).toEqual([]);
  });

  test("rejects a signed-in user outside the allowlist", async () => {
    const t = convexTest(schema, commaModules);
    const userId = await t.run((ctx) => ctx.db.insert("users", { email: "other@example.com" }));
    await expect(t.withIdentity({ subject: `${userId}|session`, email: "other@example.com" })
      .query(api.comma.queries.listConversations, { paginationOpts })).rejects.toThrow("Unauthorized");
  });

  test("paginates conversations newest first and applies overlay flags", async () => {
    const t = authed();
    await t.run(async (ctx) => {
      await ctx.db.insert("comma_conversations", conversation("oldest", 1));
      const dismissed = await ctx.db.insert("comma_conversations", conversation("dismissed", 2));
      const pinned = await ctx.db.insert("comma_conversations", conversation("pinned", 3));
      await ctx.db.insert("comma_conversation_state", {
        conversationId: dismissed,
        dismissedUnrespondedGuid: "last-dismissed",
        mutedUnresponded: false,
        markedUnread: false,
        pinned: false,
        readAt: 0,
        updatedAt: 2,
      });
      await ctx.db.insert("comma_conversation_state", {
        conversationId: pinned,
        mutedUnresponded: true,
        markedUnread: true,
        pinned: true,
        readAt: 0,
        updatedAt: 3,
      });
    });
    const first = await t.query(api.comma.queries.listConversations, { paginationOpts });
    expect(first.page.map((row) => row.displayName)).toEqual(["pinned", "dismissed"]);
    expect(first.isDone).toBe(false);
    expect(expandFlags(first.page[0].flags)).toEqual({ unresponded: false, waiting: false, unread: true, mutedUnresponded: true, pinned: true });
    expect(first.page[1].flags).toBeUndefined();
    expect(first.page.map((row) => row.unreadCount)).toEqual([undefined, undefined]);
    const second = await t.query(api.comma.queries.listConversations, {
      paginationOpts: { ...paginationOpts, cursor: first.continueCursor },
    });
    expect(second.page.map((row) => row.displayName)).toEqual(["oldest"]);
    expect(second.isDone).toBe(true);
  });

  test("unread comes from the mirrored count until Comma marks the conversation read", async () => {
    const t = authed();
    const [unread, read] = await t.run(async (ctx) => {
      const unread = await ctx.db.insert("comma_conversations", { ...conversation("unread", 20), unread: { count: 3, firstAt: 15 } });
      const read = await ctx.db.insert("comma_conversations", { ...conversation("read", 10), unread: { count: 2, firstAt: 5 } });
      await ctx.db.insert("comma_conversation_state", { conversationId: read, mutedUnresponded: false, markedUnread: false, pinned: false, readAt: 10, updatedAt: 10 });
      return [unread, read];
    });
    const { page } = await t.query(api.comma.queries.listConversations, { paginationOpts });
    expect(page.map((row) => [row._id, row.unreadCount ?? 0, expandFlags(row.flags).unread])).toEqual([[unread, 3, true], [read, 0, false]]);
  });

  test("waiting dismissal expires when the last message changes", async () => {
    const t = authed();
    const id = await t.run(async (ctx) => {
      const row = conversation("outbound", 1);
      row.lastMessage = { ...row.lastMessage!, isFromMe: true };
      const id = await ctx.db.insert("comma_conversations", row);
      await ctx.db.insert("comma_conversation_state", {
        conversationId: id,
        dismissedWaitingGuid: "last-outbound",
        mutedUnresponded: false,
        markedUnread: false,
        pinned: false,
        readAt: 0,
        updatedAt: 1,
      });
      return id;
    });
    expect(expandFlags((await t.query(api.comma.queries.getConversation, { conversationId: id }))?.flags).waiting).toBe(false);
    await t.run((ctx) => ctx.db.patch(id, { lastMessage: { guid: "new-outbound", text: "Again", dateCreated: 2, isFromMe: true, senderName: null, hasAttachments: false } }));
    expect(expandFlags((await t.query(api.comma.queries.getConversation, { conversationId: id }))?.flags).waiting).toBe(true);
  });

  test("resolves a sibling chat GUID through its alias", async () => {
    const t = authed();
    const id = await t.run(async (ctx) => {
      const id = await ctx.db.insert("comma_conversations", conversation("one", 1));
      await ctx.db.insert("comma_chat_aliases", { chatGuid: "SMS;-;one", conversationId: id, service: "SMS" });
      return id;
    });
    const resolved = await t.query(api.comma.queries.resolveChat, { chatGuid: "SMS;-;one" });
    expect(resolved?._id).toBe(id);
    expect(resolved).toEqual(await t.query(api.comma.queries.getConversation, { conversationId: id }));
    expect(await t.query(api.comma.queries.resolveChat, { chatGuid: "missing" })).toBeNull();
    await t.run((ctx) => ctx.db.delete(id));
    expect(await t.query(api.comma.queries.getConversation, { conversationId: id })).toBeNull();
    expect(await t.query(api.comma.queries.resolveChat, { chatGuid: "SMS;-;one" })).toBeNull();
  });

  test("carries the CRM a DM inherits from its person and a group owns", async () => {
    const t = authed();
    const [dm, group, plain] = await t.run(async (ctx) => {
      const address = "+16195551234";
      const personId = await ctx.db.insert("people", {
        display_name: "Tracy", normalized_phones: [address], normalized_emails: [], is_favorite: true, priority: 2,
        identity_count: 1, message_count: 0, is_self: false, auto_clustered: true, created_at: "x", updated_at: "x",
      });
      await ctx.db.insert("identities", { kind: "phone", value: address, normalized: address, person_id: personId,
        message_count: 0, chat_count: 0, is_self: false, source: "apple_contact", created_at: "x", updated_at: "x" });
      await ctx.db.insert("tags", { person_id: personId, tag: "showcase", created_at: "x" });
      const dm = await ctx.db.insert("comma_conversations", { ...conversation("dm", 3), participants: [{ address, name: null }] });
      const group = await ctx.db.insert("comma_conversations", { ...conversation("crew", 2), isGroup: true, primaryChatGuid: "iMessage;+;crew" });
      await ctx.db.insert("chat_crm", { chat_guid: "iMessage;+;crew", conversation_id: group, priority: 4, created_at: "x", updated_at: "x" });
      await ctx.db.insert("tags", { chat_guid: "iMessage;+;crew", conversation_id: group, tag: "launch", created_at: "x" });
      const plain = await ctx.db.insert("comma_conversations", conversation("plain", 1));
      return [dm, group, plain];
    });
    const crm = async (conversationId: Id<"comma_conversations">) =>
      (await t.query(api.comma.queries.getConversation, { conversationId }))?.crm;
    expect(await crm(dm)).toEqual({ is_favorite: true, priority: 2, tags: ["showcase"] });
    expect(await crm(group)).toEqual({ priority: 4, tags: ["launch"] });
    expect(await crm(plain)).toBeUndefined();
  });
});

test("suggestions require the allowed identity and return only the requested conversation", async () => {
  const t = convexTest(schema, commaModules);
  const id = await t.run((ctx) => ctx.db.insert("comma_conversations", conversation("suggestions", 1)));
  await expect(t.query(api.comma.queries.getSuggestions, { conversationId: id })).rejects.toThrow("Unauthorized");
  await expect(t.withIdentity({ email: "other@example.com" }).query(api.comma.queries.getSuggestions, { conversationId: id })).rejects.toThrow("Unauthorized");
  const allowed = t.withIdentity({ email: ALLOWED_EMAIL });
  expect(await allowed.query(api.comma.queries.getSuggestions, { conversationId: id })).toBeNull();
  const payload = { suggestions: [], event: null, recipeVersion: 1, selectedModel: "opus" as const,
    servedModel: "opus" as const, fallback: false, noReply: true };
  await t.run((ctx) => ctx.db.insert("comma_suggestions", { conversationId: id, model: "opus", anchorGuid: "latest", payload, createdAt: 42 }));
  await t.run((ctx) => ctx.db.insert("comma_suggestions", { conversationId: id, model: "terra", anchorGuid: "terra-latest", payload: { ...payload, selectedModel: "terra", servedModel: "terra" }, createdAt: 43 }));
  expect(await allowed.query(api.comma.queries.getSuggestions, { conversationId: id })).toMatchObject({ anchorGuid: "latest", payload, createdAt: 42 });
  const other = await t.run((ctx) => ctx.db.insert("comma_conversations", conversation("other", 2)));
  expect(await allowed.query(api.comma.queries.getSuggestions, { conversationId: other })).toBeNull();
});

test("a sidebar page resolves each participant once and rereads identities on the next request", async () => {
  const t = authed();
  const address = "+16195551234";
  const personId = await t.run(async (ctx) => {
    const personId = await ctx.db.insert("people", {
      display_name: "Before", normalized_phones: [address], normalized_emails: [],
      identity_count: 1, message_count: 0, is_self: false, auto_clustered: false,
      created_at: "before", updated_at: "before",
    });
    await ctx.db.insert("identities", { person_id: personId, kind: "phone", source: "manual",
      value: address, normalized: address, is_self: false, message_count: 0, chat_count: 0,
      created_at: "before", updated_at: "before" });
    for (let i = 0; i < 20; i++) {
      await ctx.db.insert("comma_conversations", {
        ...conversation(`thread-${i}`, i + 1), participants: [{ address, name: null }],
      });
    }
    return personId;
  });
  const read = () => t.run(async (ctx) => {
    let identityQueries = 0;
    const db = new Proxy(ctx.db, {
      get(target, property) {
        if (property === "query") return (table: Parameters<typeof ctx.db.query>[0]) => {
          if (table === "identities") identityQueries++;
          return target.query(table);
        };
        return Reflect.get(target, property);
      },
    });
    const registered = listConversations as typeof listConversations & {
      _handler: (ctx: QueryCtx, args: FunctionArgs<typeof api.comma.queries.listConversations>) =>
        Promise<FunctionReturnType<typeof api.comma.queries.listConversations>>;
    };
    const result = await registered._handler({ ...ctx, db }, {
      paginationOpts: { numItems: 200, cursor: null },
    });
    return { result, identityQueries };
  });
  const before = await read();
  expect(before.result.page).toHaveLength(20);
  expect(before.result.page.every((row) => row.displayName === "Before" && row.lastMessage?.senderName === undefined)).toBe(true);
  // One for the shared participant, one for the Unknown lens's Apple-contacts check.
  expect(before.identityQueries).toBe(2);
  await t.run((ctx) => ctx.db.patch(personId, { display_name: "After" }));
  const after = await read();
  expect(after.result.page.every((row) => row.displayName === "After" && row.lastMessage?.senderName === undefined)).toBe(true);
  expect(after.identityQueries).toBe(2);
});

test("conversation and message names react to identity changes without a bridge refresh", async () => {
  const t = authed();
  const { personId, conversationId } = await t.run(async (ctx) => {
    const personId = await ctx.db.insert("people", {
      display_name: "Name Before", normalized_phones: ["+16195551234"], normalized_emails: [],
      identity_count: 1, message_count: 0, is_self: false, auto_clustered: false,
      created_at: "before", updated_at: "before",
    });
    await ctx.db.insert("identities", { person_id: personId, kind: "phone", source: "manual", value: "+16195551234", normalized: "+16195551234",
      is_self: false, message_count: 0, chat_count: 0, created_at: "before", updated_at: "before" });
    const conversationId = await ctx.db.insert("comma_conversations", conversation("+16195551234", 1));
    await ctx.db.insert("comma_messages", { ...message(conversationId, "m", 1), sender: { address: "+16195551234 (smsfp)", name: "Old mirrored name" } });
    await ctx.db.insert("comma_reactions", { platform: "imessage", conversationId, targetKey: messageKey("imessage", (await ensureAccount(ctx, IMESSAGE_ACCOUNT))._id, "m"), key: "like", emoji: "👍",
      isFromMe: true, at: 1, removed: false });
    await ctx.db.insert("comma_reactions", { platform: "imessage", conversationId, targetKey: messageKey("imessage", (await ensureAccount(ctx, IMESSAGE_ACCOUNT))._id, "m"), key: "😍", emoji: "😍",
      isFromMe: false, senderAddress: "+16195551234", at: 2, removed: false });
    return { personId, conversationId };
  });
  await t.run((ctx) => ctx.db.patch(personId, { display_name: "Name After", nickname: "Nick" }));
  const view = await t.query(api.comma.queries.getConversation, { conversationId });
  expect(view).toMatchObject({ displayName: "Name After", participants: [{ address: "+16195551234" }],
    searchNames: ["nick"] });
  expect(view?.participants[0]?.name).toBeUndefined();
  expect(view?.lastMessage?.senderName).toBeUndefined();
  expect(view?.known).toBeUndefined();
  const messages = await t.query(api.comma.queries.listMessages, { conversationId, paginationOpts });
  expect(messages.page[0].sender?.name).toBe("Name After");
  expect(messages.page[0].reactions.map((r) => [r.key, r.senderName])).toEqual([["like", null], ["emoji:😍", "Name After"]]);
  const hits = await t.query(api.comma.queries.searchMessages, { query: "comet", conversationId });
  expect(hits.map((hit) => hit.sender?.name)).toEqual(["Name After"]);
});

test("a handle with no named person is unknown and named by its address, whatever the Mini once stored", async () => {
  const t = authed();
  const conversationId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("comma_conversations", {
      ...conversation("+16195550000", 1), displayName: "Stored Name", participants: [{ address: "+16195550000", name: "Stored Name" }],
    });
    await ctx.db.insert("comma_messages", { ...message(id, "m", 1), sender: { address: "+16195550000", name: "Stored Name" } });
    return id;
  });
  const unknown = await t.query(api.comma.queries.getConversation, { conversationId });
  expect(unknown).toMatchObject({
    displayName: "(619) 555-0000", participants: [{ address: "+16195550000" }], known: false,
  });
  expect(unknown?.participants[0]?.name).toBeUndefined();
  expect(unknown?.lastMessage?.senderName).toBeUndefined();
  expect(unknown?.searchNames).toBeUndefined();
  expect((await t.query(api.comma.queries.listMessages, { conversationId, paginationOpts })).page[0].sender?.name).toBeNull();
});

test("the Unknown lens fails open until Apple contacts reach the identity graph", async () => {
  const t = authed();
  const conversationId = await t.run((ctx) => ctx.db.insert("comma_conversations", conversation("+16195550000", 1)));
  const available = async () => (await t.query(api.comma.queries.getConversation, { conversationId }))?.contactsAvailable ?? true;
  expect(await available()).toBe(false);
  await t.run((ctx) => ctx.db.insert("identities", { kind: "phone", source: "apple_contact", value: "+16195557777", normalized: "+16195557777",
    is_self: false, message_count: 0, chat_count: 0, created_at: "x", updated_at: "x" }));
  expect(await available()).toBe(true);
});

describe("a conversation id from a deep link", () => {
  test("one that is not an id reads as no conversation, not a validation error", async () => {
    const t = authed();
    expect(await t.query(api.comma.queries.getConversation, { conversationId: "does-not-exist" })).toBeNull();
    expect(await t.query(api.comma.queries.listMessages, { conversationId: "does-not-exist", paginationOpts })).toMatchObject({ page: [], isDone: true });
    expect(await t.query(api.comma.history.messageWindow, { conversationId: "does-not-exist", around: 1 })).toEqual([]);
  });
});
