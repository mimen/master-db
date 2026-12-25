import { convexTest, type TestConvex } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { imessage } from "./conversationIdentity";
import { reactionsOf } from "./reactionStore";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);

type T = TestConvex<typeof schema>;

async function seedDm(t: T, address: string, chats: { chatGuid: string; lastMessageAt: number }[]) {
  const key = imessage.conversationKey({
    isGroup: false,
    primaryChatGuid: chats[0]!.chatGuid,
    participants: [{ address, name: null }],
  });
  const map = await t.mutation(internal.comma.internal.upsertConversations, {
    conversations: [
      {
        conversationKey: key,
        chats,
        displayName: address,
        isGroup: false,
        participants: [{ address, name: null }],
        isSpam: false,
        hasGroupPhoto: false,
        lastMessageAt: Math.max(...chats.map((c) => c.lastMessageAt)),
      },
    ],
  });
  return map[chats[0]!.chatGuid]!;
}

function message(conversationId: Id<"comma_conversations">, guid: string, overrides: Record<string, unknown> = {}) {
  return {
    guid,
    conversationId,
    chatGuid: "iMessage;-;+15550001111",
    dateCreated: 1000,
    isFromMe: false,
    text: guid,
    service: "iMessage" as const,
    sender: { address: "+15550001111", name: "Alex" },
    error: 0,
    edited: false,
    retracted: false,
    isTapback: false,
    reactions: [],
    isGroupEvent: false,
    mentions: [],
    attachmentGuids: [],
    sourceVersion: 1,
    ...overrides,
  };
}

function tapbackRow(conversationId: Id<"comma_conversations">, guid: string, targetGuid: string, extra: Record<string, unknown>) {
  const { reaction = "love", emoji, remove = false, ...rest } = extra as {
    reaction?: string;
    emoji?: string;
    remove?: boolean;
  } & Record<string, unknown>;
  return message(conversationId, guid, {
    isTapback: true,
    tapbackTargetGuid: targetGuid,
    tapback: { targetGuid, reaction, remove, ...(emoji ? { emoji } : {}) },
    text: "",
    ...rest,
  });
}

/** What readers see on a message: its merged reactions. */
async function shown(t: T, guid: string) {
  return await t.run(async (ctx) => {
    const target = await ctx.db.query("comma_messages").withIndex("by_guid", (q) => q.eq("guid", guid)).unique();
    return target ? await reactionsOf(ctx, target) : [];
  });
}

describe("upsertConversations", () => {
  test("corrects a legacy numeric key without duplicating or moving references", async () => {
    const t = convexTest(schema, modules);
    const chatGuid = "SMS;-;900080006201";
    const input = { conversationKey: "dm:+900080006201", chats: [{ chatGuid, lastMessageAt: 1000 }],
      displayName: "900080006201", isGroup: false, participants: [{ address: "900080006201", name: null }],
      isSpam: false, hasGroupPhoto: false, lastMessageAt: 1000 };
    const first = (await t.mutation(internal.comma.internal.upsertConversations, { conversations: [input] }))[chatGuid]!;
    await t.mutation(internal.comma.internal.upsertMessages, { messages: [message(first, "legacy-message", { chatGuid })] });
    await t.run((ctx) => ctx.db.insert("comma_drafts", { conversationId: first, text: "draft", updatedAt: 1000 }));
    const updated = { ...input, conversationKey: "dm:900080006201" };
    const second = (await t.mutation(internal.comma.internal.upsertConversations, { conversations: [updated] }))[chatGuid];
    expect(second).toBe(first);
    await t.mutation(internal.comma.internal.upsertConversations, { conversations: [updated] });
    const rows = await t.run((ctx) => ctx.db.query("comma_conversations").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].conversationKey).toBe("dm:900080006201");
    expect(rows[0].lastMessage?.guid).toBe("legacy-message");
    const aliases = await t.run((ctx) => ctx.db.query("comma_chat_aliases").collect());
    expect(aliases[0].conversationId).toBe(first);
    const drafts = await t.run((ctx) => ctx.db.query("comma_drafts").collect());
    expect(drafts[0].conversationId).toBe(first);
  });
  test("re-upserting an unchanged chat leaves the row untouched; a rename writes it", async () => {
    const t = convexTest(schema, modules);
    const chatGuid = "iMessage;-;+15550004444";
    const input = { conversationKey: "dm:+15550004444", chats: [{ chatGuid, lastMessageAt: 1000 }],
      displayName: "Ana", isGroup: false, participants: [{ address: "+15550004444", name: "Ana" }],
      isSpam: false, hasGroupPhoto: false, lastMessageAt: 1000 };
    const id = (await t.mutation(internal.comma.internal.upsertConversations, { conversations: [input] }))[chatGuid]!;
    const before = await t.run((ctx) => ctx.db.get(id));
    await t.run((ctx) => ctx.db.patch(id, { updatedAt: 1 }));
    await t.mutation(internal.comma.internal.upsertConversations, { conversations: [input] });
    expect((await t.run((ctx) => ctx.db.get(id)))?.updatedAt).toBe(1);
    await t.mutation(internal.comma.internal.upsertConversations, { conversations: [{ ...input, displayName: "Ana B" }] });
    const after = await t.run((ctx) => ctx.db.get(id));
    expect(after?.displayName).toBe("Ana B");
    expect(after?.updatedAt).toBeGreaterThanOrEqual(before!.updatedAt);
  });

  test("keeps numbers from different countries apart", async () => {
    const t = convexTest(schema, modules);
    const us = await seedDm(t, "+15550001111", [{ chatGuid: "SMS;-;+15550001111", lastMessageAt: 2000 }]);
    const uk = await seedDm(t, "+445550001111", [{ chatGuid: "iMessage;-;+445550001111", lastMessageAt: 1000 }]);
    expect(us).not.toBe(uk);
  });

  test("re-points an alias that moved to another conversation", async () => {
    const t = convexTest(schema, modules);
    const first = await seedDm(t, "+15550001111", [{ chatGuid: "SMS;-;+15550002222", lastMessageAt: 1 }]);
    const second = await seedDm(t, "+15550003333", [{ chatGuid: "SMS;-;+15550002222", lastMessageAt: 2 }]);
    const alias = await t.run((ctx) =>
      ctx.db
        .query("comma_chat_aliases")
        .withIndex("by_chatGuid", (q) => q.eq("chatGuid", "SMS;-;+15550002222"))
        .unique(),
    );
    expect(first).not.toBe(second);
    expect(alias?.conversationId).toBe(second);
  });
});

describe("upsertMessages", () => {
  test("skips rows whose sourceVersion is not newer", async () => {
    const t = convexTest(schema, modules);
    const c = await seedDm(t, "+15550001111", [{ chatGuid: "iMessage;-;+15550001111", lastMessageAt: 1000 }]);
    await t.mutation(internal.comma.internal.upsertMessages, { messages: [message(c, "m1", { sourceVersion: 5 })] });
    const result = await t.mutation(internal.comma.internal.upsertMessages, {
      messages: [message(c, "m1", { text: "stale", sourceVersion: 5 })],
    });
    expect(result).toEqual({ written: 0, skipped: 1 });
    const row = await t.run((ctx) => ctx.db.query("comma_messages").withIndex("by_guid", (q) => q.eq("guid", "m1")).unique());
    expect(row?.text).toBe("m1");
  });

  test("stores an adapter's model text, and a newer version without it clears it", async () => {
    const t = convexTest(schema, modules);
    const c = await seedDm(t, "+15550001111", [{ chatGuid: "iMessage;-;+15550001111", lastMessageAt: 1000 }]);
    const row = () => t.run((ctx) => ctx.db.query("comma_messages").withIndex("by_guid", (q) => q.eq("guid", "m1")).unique());
    await t.mutation(internal.comma.internal.upsertMessages, {
      messages: [message(c, "m1", { text: "hi\n> quoted", modelText: "hi", subject: "Friday", threadRef: "t1" })],
    });
    expect(await row()).toMatchObject({ text: "hi\n> quoted", modelText: "hi", subject: "Friday", threadRef: "t1" });
    await t.mutation(internal.comma.internal.upsertMessages, { messages: [message(c, "m1", { text: "hi, edited", sourceVersion: 2 })] });
    const edited = await row();
    expect(edited?.text).toBe("hi, edited");
    expect([edited?.modelText, edited?.subject, edited?.threadRef]).toEqual([undefined, undefined, undefined]);
  });

  test("a tapback lands as a reaction, not a message row, and shows on its target once that arrives", async () => {
    const t = convexTest(schema, modules);
    const c = await seedDm(t, "+15550001111", [{ chatGuid: "iMessage;-;+15550001111", lastMessageAt: 1000 }]);
    await t.mutation(internal.comma.internal.upsertMessages, {
      messages: [tapbackRow(c, "tb1", "m1", { dateCreated: 1100, emoji: "😍", reaction: "emoji" })],
    });
    await t.mutation(internal.comma.internal.upsertMessages, { messages: [message(c, "m1")] });
    expect(await t.run((ctx) => ctx.db.query("comma_messages").withIndex("by_guid", (q) => q.eq("guid", "tb1")).unique())).toBeNull();
    expect(await shown(t, "m1")).toEqual([
      { key: "emoji:😍", emoji: "😍", isFromMe: false, senderName: null, senderAddress: "+15550001111", type: "emoji" },
    ]);
    expect((await t.run((ctx) => ctx.db.get(c)))?.platform).toBe("imessage");
    expect((await t.run((ctx) => ctx.db.query("comma_messages").withIndex("by_guid", (q) => q.eq("guid", "m1")).unique()))?.platform).toBe("imessage");
  });

  test("a removal drops the same sender's matching reaction, and an older add arriving late does not bring it back", async () => {
    const t = convexTest(schema, modules);
    const c = await seedDm(t, "+15550001111", [{ chatGuid: "iMessage;-;+15550001111", lastMessageAt: 1000 }]);
    const add = tapbackRow(c, "tb1", "m1", { dateCreated: 1100, isFromMe: true, sender: undefined });
    await t.mutation(internal.comma.internal.upsertMessages, {
      messages: [message(c, "m1"), tapbackRow(c, "tb2", "m1", { dateCreated: 1200, isFromMe: true, sender: undefined, remove: true })],
    });
    expect(await t.mutation(internal.comma.internal.upsertMessages, { messages: [add] })).toEqual({ written: 0, skipped: 1 });
    expect(await shown(t, "m1")).toEqual([]);
  });

  test("changing a tapback keeps each key's own state, and a replayed batch writes nothing", async () => {
    const t = convexTest(schema, modules);
    const c = await seedDm(t, "+15550001111", [{ chatGuid: "iMessage;-;+15550001111", lastMessageAt: 1000 }]);
    const batch = [
      message(c, "m1"),
      tapbackRow(c, "tb1", "m1", { dateCreated: 1100, reaction: "love" }),
      tapbackRow(c, "tb2", "m1", { dateCreated: 1200, reaction: "love", remove: true }),
      tapbackRow(c, "tb3", "m1", { dateCreated: 1300, reaction: "like" }),
    ];
    await t.mutation(internal.comma.internal.upsertMessages, { messages: batch });
    expect((await shown(t, "m1")).map((r) => [r.key, r.emoji])).toEqual([["like", "👍"]]);
    expect(await t.mutation(internal.comma.internal.upsertMessages, { messages: batch.slice(1) })).toEqual({ written: 0, skipped: 3 });
  });

  test("lastMessage ignores tapbacks and retracted messages", async () => {
    const t = convexTest(schema, modules);
    const c = await seedDm(t, "+15550001111", [{ chatGuid: "iMessage;-;+15550001111", lastMessageAt: 1000 }]);
    await t.mutation(internal.comma.internal.upsertMessages, {
      messages: [
        message(c, "m1", { dateCreated: 1000 }),
        message(c, "m2", { dateCreated: 2000, retracted: true }),
        tapbackRow(c, "tb1", "m1", { dateCreated: 3000 }),
      ],
    });
    const conversation = await t.run((ctx) => ctx.db.get(c));
    expect(conversation?.lastMessage?.guid).toBe("m1");
  });
});

describe("replaceScheduled", () => {
  test("deletes rows missing from the snapshot", async () => {
    const t = convexTest(schema, modules);
    const item = { chatGuid: "iMessage;-;+15550001111", text: "hi", sendAt: 5, status: "pending" as const };
    await t.mutation(internal.comma.internal.replaceScheduled, { items: [{ bbId: 1, ...item }, { bbId: 2, ...item }] });
    const result = await t.mutation(internal.comma.internal.replaceScheduled, { items: [{ bbId: 2, ...item }] });
    expect(result).toEqual({ upserted: 1, deleted: 1 });
  });

  test("keeps a row Comma scheduled itself, which BlueBubbles never lists", async () => {
    const t = convexTest(schema, modules);
    const own = await t.run((ctx) => ctx.db.insert("comma_scheduled", {
      text: "hi", sendAt: 5, status: "pending", updatedAt: 1, payload: { kind: "send", text: "hi" },
    }));
    expect(await t.mutation(internal.comma.internal.replaceScheduled, { items: [] })).toEqual({ upserted: 0, deleted: 0 });
    expect(await t.run((ctx) => ctx.db.get(own))).not.toBeNull();
  });
});

// The committed generated API predates replaceUnread.
const replaceUnread = (internal.comma.internal as typeof internal.comma.internal & {
  replaceUnread: import("convex/server").FunctionReference<"mutation", "internal", { chats: { chatGuid: string; count: number; firstAt: number }[] }, { changed: number; unresolved: number }>;
}).replaceUnread;

describe("replaceUnread", () => {
  test("sums sibling chats and clears conversations that were read since", async () => {
    const t = convexTest(schema, modules);
    const merged = await seedDm(t, "+15550001111", [
      { chatGuid: "iMessage;-;+15550001111", lastMessageAt: 2000 },
      { chatGuid: "SMS;-;+15550001111", lastMessageAt: 1000 },
    ]);
    const other = await seedDm(t, "+15550002222", [{ chatGuid: "iMessage;-;+15550002222", lastMessageAt: 3000 }]);
    const first = await t.mutation(replaceUnread, { chats: [
      { chatGuid: "iMessage;-;+15550001111", count: 2, firstAt: 1800 },
      { chatGuid: "SMS;-;+15550001111", count: 1, firstAt: 900 },
      { chatGuid: "iMessage;-;+15550002222", count: 1, firstAt: 3000 },
      { chatGuid: "iMessage;-;unknown", count: 1, firstAt: 1 },
    ] });
    expect(first).toEqual({ changed: 2, unresolved: 1 });
    expect((await t.run((ctx) => ctx.db.get(merged)))?.unread).toEqual({ count: 3, firstAt: 900 });
    const second = await t.mutation(replaceUnread, { chats: [
      { chatGuid: "iMessage;-;+15550001111", count: 2, firstAt: 1800 },
      { chatGuid: "SMS;-;+15550001111", count: 1, firstAt: 900 },
    ] });
    expect(second).toEqual({ changed: 1, unresolved: 0 });
    expect((await t.run((ctx) => ctx.db.get(other)))?.unread).toBeUndefined();
  });

  test("an unchanged snapshot writes nothing; read and newly unread rows both settle", async () => {
    const t = convexTest(schema, modules);
    const a = await seedDm(t, "+15550001111", [{ chatGuid: "iMessage;-;+15550001111", lastMessageAt: 1 }]);
    const b = await seedDm(t, "+15550002222", [{ chatGuid: "iMessage;-;+15550002222", lastMessageAt: 2 }]);
    const snapshot = { chats: [{ chatGuid: "iMessage;-;+15550001111", count: 1, firstAt: 1 }] };
    expect(await t.mutation(replaceUnread, snapshot)).toEqual({ changed: 1, unresolved: 0 });
    expect(await t.mutation(replaceUnread, snapshot)).toEqual({ changed: 0, unresolved: 0 });
    expect(await t.mutation(replaceUnread, { chats: [{ chatGuid: "iMessage;-;+15550002222", count: 4, firstAt: 2 }] }))
      .toEqual({ changed: 2, unresolved: 0 });
    expect((await t.run((ctx) => ctx.db.get(a)))?.unread).toBeUndefined();
    expect((await t.run((ctx) => ctx.db.get(b)))?.unread).toEqual({ count: 4, firstAt: 2 });
  });

  test("a chat GUID counts for the conversation its alias names, not one whose chatGuids still lists it", async () => {
    const t = convexTest(schema, modules);
    const sms = "SMS;-;+15550001111";
    const old = await seedDm(t, "+15550001111", [{ chatGuid: sms, lastMessageAt: 1 }]);
    const snapshot = { chats: [{ chatGuid: sms, count: 1, firstAt: 1 }] };
    await t.mutation(replaceUnread, snapshot);
    // The chat joins another conversation; the old one keeps the GUID in chatGuids until the bridge rewrites it.
    const moved = await seedDm(t, "+15550002222", [{ chatGuid: "iMessage;-;+15550002222", lastMessageAt: 2 }, { chatGuid: sms, lastMessageAt: 1 }]);
    expect((await t.run((ctx) => ctx.db.get(old)))?.chatGuids).toEqual([sms]);
    expect(await t.mutation(replaceUnread, snapshot)).toEqual({ changed: 2, unresolved: 0 });
    expect((await t.run((ctx) => ctx.db.get(old)))?.unread).toBeUndefined();
    expect((await t.run((ctx) => ctx.db.get(moved)))?.unread).toEqual({ count: 1, firstAt: 1 });
  });
});

describe("setAttachmentStorage", () => {
  test("links either file without changing the row version or clearing the other file", async () => {
    const t = convexTest(schema, modules);
    const conversationId = await seedDm(t, "+15550001111", [{ chatGuid: "iMessage;-;+15550001111", lastMessageAt: 1 }]);
    const attachment = { guid: "photo", messageGuid: "m1", conversationId,
      isOnDisk: true, isSticker: false, hideAttachment: false, sourceVersion: 5, transcript: "hello" };
    await t.mutation(internal.comma.internal.upsertAttachments, { attachments: [attachment] });
    const thumbStorageId = await t.run((ctx) => ctx.storage.store(new Blob(["thumb"], { type: "image/jpeg" })));
    const originalStorageId = await t.run((ctx) => ctx.storage.store(new Blob(["original"], { type: "image/jpeg" })));
    expect(await t.mutation(internal.comma.internal.setAttachmentStorage, { guid: "missing", thumbStorageId })).toBe(false);
    for (let i = 0; i < 2; i++) {
      expect(await t.mutation(internal.comma.internal.setAttachmentStorage, { guid: "photo", thumbStorageId })).toBe(true);
    }
    await t.mutation(internal.comma.internal.setAttachmentStorage, { guid: "photo", originalStorageId });
    let row = await t.run((ctx) => ctx.db.query("comma_attachments").first());
    expect(row).toMatchObject({ thumbStorageId, originalStorageId, transcript: "hello", sourceVersion: 5 });
    await t.mutation(internal.comma.internal.upsertAttachments, { attachments: [{ ...attachment, sourceVersion: 6 }] });
    row = await t.run((ctx) => ctx.db.query("comma_attachments").first());
    expect(row).toMatchObject({ thumbStorageId, originalStorageId, sourceVersion: 6 });
  });
});

describe("mediaBacklog", () => {
  // The Mini downloads through BlueBubbles, which has never heard of a Gmail or Slack file.
  test("offers the Mini only iMessage attachments, including rows from before platforms", async () => {
    const t = convexTest(schema, modules);
    const conversationId = await seedDm(t, "+15550001111", [{ chatGuid: "iMessage;-;+15550001111", lastMessageAt: 1 }]);
    await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["file"]));
      const row = { messageGuid: "m1", conversationId, hideAttachment: false, sourceVersion: 0 };
      await ctx.db.insert("comma_attachments", { ...row, guid: "legacy" });
      await ctx.db.insert("comma_attachments", { ...row, guid: "photo", platform: "imessage" });
      await ctx.db.insert("comma_attachments", { ...row, guid: "stored", platform: "imessage", thumbStorageId: storageId, originalStorageId: storageId });
      await ctx.db.insert("comma_attachments", { ...row, guid: "invoice", platform: "gmail" });
      await ctx.db.insert("comma_attachments", { ...row, guid: "screenshot", platform: "slack" });
    });
    const page = await t.mutation(internal.comma.internal.mediaBacklog, { cursor: null, limit: 500 });
    expect(page.items.map((item) => item.guid)).toEqual(["legacy", "photo"]);
    expect(page.isDone).toBe(true);
  });
});

describe("mergeDuplicateConversations", () => {
  test("folds a re-keyed duplicate into the older conversation id", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
      const base = { primaryChatGuid: "SMS;-;900080006201", chatGuids: ["SMS;-;900080006201"], displayName: "x", isGroup: false, participants: [], isSpam: false, hasGroupPhoto: false, lastMessageAt: 5, updatedAt: 1 };
      const old = await ctx.db.insert("comma_conversations", { ...base, conversationKey: "dm:+900080006201" });
      const dup = await ctx.db.insert("comma_conversations", { ...base, conversationKey: "dm:900080006201" });
      await ctx.db.insert("comma_chat_aliases", { chatGuid: "SMS;-;900080006201", conversationId: dup, service: "SMS" });
      return { old, dup };
    });
    const merges = await t.mutation(internal.comma.internal.mergeDuplicateConversations, { dryRun: false });
    const rows = await t.run((ctx) => ctx.db.query("comma_conversations").collect());
    const alias = await t.run((ctx) => ctx.db.query("comma_chat_aliases").first());
    expect(merges).toEqual([{ kept: ids.old, removed: ids.dup, key: "dm:900080006201" }]);
    expect(rows.map((row) => [row._id, row.conversationKey])).toEqual([[ids.old, "dm:900080006201"]]);
    expect(alias?.conversationId).toBe(ids.old);
  });

  test("merges singleton state/draft/suggestion/crm conflicts without breaking .unique() and re-points agent chats", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
      const base = { primaryChatGuid: "SMS;-;900080006202", displayName: "x", isGroup: false, participants: [], isSpam: false, hasGroupPhoto: false, updatedAt: 1 };
      const old = await ctx.db.insert("comma_conversations", { ...base, conversationKey: "dm:+900080006202", chatGuids: ["SMS;-;900080006202"], lastMessageAt: 5, lastMessage: { guid: "m1", text: "old", dateCreated: 5, isFromMe: false, hasAttachments: false, senderName: null } });
      const dup = await ctx.db.insert("comma_conversations", { ...base, conversationKey: "dm:900080006202", chatGuids: ["SMS;-;900080006202", "iMessage;-;900080006202"], lastMessageAt: 10, lastMessage: { guid: "m2", text: "newer", dateCreated: 10, isFromMe: false, hasAttachments: false, senderName: null } });
      await ctx.db.insert("comma_drafts", { conversationId: old, text: "older draft", updatedAt: 5 });
      await ctx.db.insert("comma_drafts", { conversationId: dup, text: "newer draft", updatedAt: 20 });
      await ctx.db.insert("comma_conversation_state", { conversationId: old, pinned: true, mutedUnresponded: false, markedUnread: false, readAt: 10, updatedAt: 5 });
      await ctx.db.insert("comma_conversation_state", { conversationId: dup, pinned: false, mutedUnresponded: true, markedUnread: false, readAt: 30, updatedAt: 15 });
      const payload = { suggestions: [], event: null, recipeVersion: 1, selectedModel: "opus" as const, servedModel: "opus" as const, fallback: false, noReply: true };
      await ctx.db.insert("comma_suggestions", { conversationId: old, model: "opus", anchorGuid: "a1", payload, createdAt: 1 });
      await ctx.db.insert("comma_suggestions", { conversationId: dup, model: "opus", anchorGuid: "a2", payload, createdAt: 2 });
      await ctx.db.insert("comma_agent_chats", { conversationId: dup, model: "claude-opus-5-6", effort: "high", state: "idle", createdAt: 1, updatedAt: 1 });
      return { old, dup };
    });
    await t.mutation(internal.comma.internal.mergeDuplicateConversations, { dryRun: false });
    const after = await t.run(async (ctx) => ({
      conv: await ctx.db.get(ids.old),
      draft: await ctx.db.query("comma_drafts").withIndex("by_conversationId", (q) => q.eq("conversationId", ids.old)).unique(),
      state: await ctx.db.query("comma_conversation_state").withIndex("by_conversationId", (q) => q.eq("conversationId", ids.old)).unique(),
      shelf: await ctx.db.query("comma_suggestions").withIndex("by_conversation_model", (q) => q.eq("conversationId", ids.old).eq("model", "opus")).unique(),
      agent: await ctx.db.query("comma_agent_chats").withIndex("by_conversationId", (q) => q.eq("conversationId", ids.old)).collect(),
    }));
    expect(after.conv?.chatGuids).toEqual(["SMS;-;900080006202", "iMessage;-;900080006202"]);
    expect(after.conv?.lastMessage?.guid).toBe("m2");
    expect(after.draft?.text).toBe("newer draft");
    expect(after.state).toMatchObject({ pinned: true, mutedUnresponded: true, readAt: 30 });
    expect(after.shelf?.anchorGuid).toBe("a2");
    expect(after.agent).toHaveLength(1);
  });
});

test("suggestions replace the latest shelf per model without crashing when both models exist", async () => {
  const t = convexTest(schema, modules);
  const conversationId = await seedDm(t, "+15550001111", [{ chatGuid: "iMessage;-;+15550001111", lastMessageAt: 1 }]);
  const otherId = await seedDm(t, "+15550002222", [{ chatGuid: "iMessage;-;+15550002222", lastMessageAt: 1 }]);
  const payload = { suggestions: [], event: null, recipeVersion: 1, selectedModel: "opus" as const,
    servedModel: "opus" as const, fallback: false, noReply: true };
  await t.mutation(internal.comma.internal.setSuggestions, { conversationId, anchorGuid: "first", payload });
  await t.mutation(internal.comma.internal.setSuggestions, { conversationId, anchorGuid: "terra-1", payload: { ...payload, selectedModel: "terra", servedModel: "terra" } });
  await t.mutation(internal.comma.internal.setSuggestions, { conversationId: otherId, anchorGuid: "other", payload });
  await t.mutation(internal.comma.internal.setSuggestions, { conversationId, anchorGuid: "newest", payload: { ...payload, recipeVersion: 2 } });
  await t.mutation(internal.comma.internal.setSuggestions, { conversationId, anchorGuid: "newest", payload: { ...payload, recipeVersion: 2 } });
  const rows = await t.run((ctx) => ctx.db.query("comma_suggestions").collect());
  expect(rows).toHaveLength(3);
  expect(rows.find((row) => row.conversationId === conversationId && row.model === "opus")).toMatchObject({ anchorGuid: "newest", payload: { recipeVersion: 2 } });
  expect(rows.find((row) => row.conversationId === conversationId && row.model === "terra")?.anchorGuid).toBe("terra-1");
  expect(rows.find((row) => row.conversationId === otherId)?.anchorGuid).toBe("other");
});
