import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api, internal } from "../_generated/api";
import { ALLOWED_EMAIL } from "../_lib/authed";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);

async function setup() {
  const t = convexTest(schema, modules);
  const userId = await t.run((ctx) => ctx.db.insert("users", { email: ALLOWED_EMAIL }));
  const accountId = await t.run((ctx) => ctx.db.insert("comma_accounts", {
    platform: "imessage", externalId: "imessage", label: "iMessage", selfHandles: ["+15550009999"], health: "ok", createdAt: 1,
  }));
  const chatGuid = "iMessage;-;+15550001111";
  const conversationId = await t.run((ctx) => ctx.db.insert("comma_conversations", {
    platform: "imessage", accountId, conversationKey: "dm:+15550001111", primaryChatGuid: chatGuid, chatGuids: [chatGuid],
    displayName: "Alex", isGroup: false, participants: [{ address: "+15550001111", name: "Alex" }],
    lastMessageAt: 200, isSpam: false, hasGroupPhoto: false, updatedAt: 200,
    lastMessage: { guid: "m2", text: "second", dateCreated: 200, isFromMe: false, senderName: "Alex", hasAttachments: false },
  }));
  await t.run(async (ctx) => {
    await ctx.db.insert("comma_messages", {
      platform: "imessage", accountId, guid: "m1", conversationId, dateCreated: 100, isFromMe: false, text: "first",
      imessage: { chatGuid, service: "iMessage", error: 0, isAssociatedMessage: false },
      edited: false, retracted: false, isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 1,
    });
    await ctx.db.insert("comma_messages", {
      platform: "imessage", accountId, guid: "m2", conversationId, dateCreated: 200, isFromMe: false, text: "second",
      imessage: { chatGuid, service: "iMessage", error: 0, isAssociatedMessage: false },
      edited: false, retracted: false, isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 1,
    });
  });
  return { t, as: t.withIdentity({ subject: `${userId}|session` }), accountId, conversationId };
}

describe("applyIMessageResult", () => {
  test("a confirmed Delete for Me retracts the message and updates or clears the conversation preview", async () => {
    const { t, as, conversationId } = await setup();
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "del-2", conversationId, payload: { kind: "delete", messageGuid: "m2" } });
    const [claim2] = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 1, lane: "imessage" });
    await t.mutation(internal.comma.outbox.completeOutbox, {
      clientKey: "del-2", claimToken: claim2!.claimToken!, status: "sent", result: { kind: "delete", ok: true },
    });
    const m2 = await t.run((ctx) => ctx.db.query("comma_messages").withIndex("by_guid", (q) => q.eq("guid", "m2")).unique());
    expect(m2?.retracted).toBe(true);
    expect((await t.run((ctx) => ctx.db.get(conversationId)))?.lastMessage?.guid).toBe("m1");

    // Deleting the last remaining message clears lastMessage instead of keeping a stale preview.
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "del-1", conversationId, payload: { kind: "delete", messageGuid: "m1" } });
    const [claim1] = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 1, lane: "imessage" });
    await t.mutation(internal.comma.outbox.completeOutbox, {
      clientKey: "del-1", claimToken: claim1!.claimToken!, status: "sent", result: { kind: "delete", ok: true },
    });
    expect((await t.run((ctx) => ctx.db.get(conversationId)))?.lastMessage).toBeUndefined();
  });

  test("a quick reaction removal still wins even when the Mac dated the add slightly after the remove request", async () => {
    const { t, as, accountId, conversationId } = await setup();
    const targetKey = `imessage:${accountId}:m2`;
    await as.mutation(api.comma.outbox.enqueue, {
      clientKey: "unreact-1", conversationId, payload: { kind: "react", messageGuid: "m2", reaction: "love", remove: true },
    });
    // Mac clocks/timestamps the original add 500ms after our enqueue timestamp.
    const row = await t.run((ctx) => ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", "unreact-1")).unique());
    await t.run((ctx) => ctx.db.insert("comma_reactions", {
      platform: "imessage", conversationId, targetKey, key: "love", isFromMe: true, at: row!.createdAt + 500, removed: false,
    }));
    const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 1, lane: "imessage" });
    await t.mutation(internal.comma.outbox.completeOutbox, {
      clientKey: "unreact-1", claimToken: claim!.claimToken!, status: "sent", result: { kind: "react", ok: true },
    });
    const stored = await t.run((ctx) => ctx.db.query("comma_reactions").withIndex("by_targetKey", (q) => q.eq("targetKey", targetKey)).collect());
    expect(stored.map((r) => [r.key, r.removed])).toEqual([["love", true]]);
  });
});
