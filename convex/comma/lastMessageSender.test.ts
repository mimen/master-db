import { makeFunctionReference, type FunctionReference } from "convex/server";
import { convexTest, type TestConvex } from "convex-test";
import { describe, expect, test } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ALLOWED_EMAIL } from "../_lib/authed";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);
type T = TestConvex<typeof schema>;
type ConversationId = Id<"comma_conversations">;

const GROUP = "iMessage;+;crew";
const SIBLING = "SMS;+;crew";
const MAE = "+15550001111";
const SAM = "+15550002222";

const snapshot = (chats: string[], lastMessage?: { guid: string; isFromMe: boolean }) => ({
  conversationKey: "g:crew", chats: chats.map((chatGuid) => ({ chatGuid, lastMessageAt: 1000 })), displayName: "Crew", isGroup: true,
  participants: [MAE, SAM].map((address) => ({ address, name: null })), isSpam: false, hasGroupPhoto: false, lastMessageAt: 1000,
  ...(lastMessage ? { lastMessage: { ...lastMessage, text: "hi", dateCreated: 1000, senderName: "Mirrored", hasAttachments: false } } : {}),
});

const message = (conversationId: ConversationId, guid: string, at: number, sender: string | null, chatGuid = GROUP) => ({
  guid, conversationId, chatGuid, dateCreated: at, isFromMe: sender === null, text: guid, service: chatGuid === GROUP ? "iMessage" as const : "SMS" as const,
  error: 0, edited: false, retracted: false, isTapback: false, reactions: [], isGroupEvent: false, mentions: [], attachmentGuids: [],
  sourceVersion: 1, ...(sender ? { sender: { address: sender, name: null } } : {}),
});

const group = async (t: T, chats = [GROUP]) =>
  (await t.mutation(internal.comma.internal.upsertConversations, { conversations: [snapshot(chats)] }))[GROUP]!;

const preview = (t: T, id: ConversationId) => t.run(async (ctx) => (await ctx.db.get(id))?.lastMessage);

describe("every writer of a conversation's preview stamps its sender's address", () => {
  test("message ingest names the inbound sender, and null once Milad's own message is newest", async () => {
    const t = convexTest(schema, modules);
    const id = await group(t);
    await t.mutation(internal.comma.internal.upsertMessages, { messages: [message(id, "m1", 2000, `${MAE} (smsfp)`)] });
    expect(await preview(t, id)).toMatchObject({ guid: "m1", senderAddress: `${MAE} (smsfp)` });
    await t.mutation(internal.comma.internal.upsertMessages, { messages: [{ ...message(id, "m2", 3000, "+15550000000"), isFromMe: true }] });
    expect(await preview(t, id)).toMatchObject({ guid: "m2", isFromMe: true, senderAddress: null });
  });

  test("a pending send's preview names no sender", async () => {
    const t = convexTest(schema, modules);
    const id = await group(t);
    const userId = await t.run((ctx) => ctx.db.insert("users", { email: ALLOWED_EMAIL }));
    await t.withIdentity({ subject: `${userId}|session` }).mutation(api.comma.outbox.enqueue,
      { clientKey: "k", conversationId: id, payload: { kind: "send", text: "hello" } });
    expect(await preview(t, id)).toMatchObject({ guid: "temp-k", senderAddress: null });
  });

  test("a snapshot filling a gap names its row's sender, or null when no row backs it", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.mutation(internal.comma.internal.upsertConversations, { conversations: [snapshot([GROUP], { guid: "m1", isFromMe: false })] });
    const id = ids[GROUP]!;
    expect(await preview(t, id)).toMatchObject({ guid: "m1", senderName: "Mirrored", senderAddress: null });

    await t.run(async (ctx) => {
      await ctx.db.patch(id, { lastMessage: undefined });
      await ctx.db.insert("comma_messages", { platform: "imessage", ...message(id, "m1", 1000, SAM) });
    });
    await t.mutation(internal.comma.internal.upsertConversations, { conversations: [snapshot([GROUP], { guid: "m1", isFromMe: false })] });
    expect(await preview(t, id)).toMatchObject({ guid: "m1", senderAddress: SAM });
  });

  test("deleting one chat of a conversation re-points the preview at a surviving message's sender", async () => {
    const t = convexTest(schema, modules);
    const id = await group(t, [GROUP, SIBLING]);
    await t.mutation(internal.comma.internal.upsertMessages, { messages: [
      message(id, "survivor", 1000, SAM, SIBLING), message(id, "deleted", 2000, MAE),
    ] });
    const deleteChat = makeFunctionReference<"mutation", { chatGuid: string; phase?: string; cursor?: string }, { done: boolean; phase?: string; cursor?: string }>(
      "comma/deletions:deleteChat") as unknown as FunctionReference<"mutation", "internal", { chatGuid: string; phase?: string; cursor?: string }, { done: boolean; phase?: string; cursor?: string }>;
    let page: { done: boolean; phase?: string; cursor?: string } = { done: false };
    while (!page.done) page = await t.mutation(deleteChat, { chatGuid: GROUP, ...(page.phase ? { phase: page.phase } : {}), ...(page.cursor ? { cursor: page.cursor } : {}) });
    expect(await preview(t, id)).toMatchObject({ guid: "survivor", senderAddress: SAM });
  });

  test("merging a duplicate keeps the stamped preview it carries", async () => {
    const t = convexTest(schema, modules);
    const kept = await t.run(async (ctx) => {
      const base = { primaryChatGuid: GROUP, chatGuids: [GROUP], displayName: "x", isGroup: true, participants: [], isSpam: false, hasGroupPhoto: false, lastMessageAt: 5, updatedAt: 1 };
      const old = await ctx.db.insert("comma_conversations", { ...base, conversationKey: "g:old" });
      await ctx.db.insert("comma_conversations", { ...base, conversationKey: "g:crew",
        lastMessage: { guid: "m1", text: "hi", dateCreated: 5, isFromMe: false, senderName: null, senderAddress: MAE, hasAttachments: false } });
      return old;
    });
    await t.mutation(internal.comma.internal.mergeDuplicateConversations, { dryRun: false });
    expect(await preview(t, kept)).toMatchObject({ guid: "m1", senderAddress: MAE });
  });
});

describe("the preview senders backfill", () => {
  test("reports first, then stamps every shape as the lists resolve it today, once", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
      const gmail = await ctx.db.insert("comma_accounts", {
        platform: "gmail", externalId: "me@example.com", label: "Mail", selfHandles: ["me@example.com"], health: "ok", createdAt: 1,
      });
      const base = { displayName: "x", participants: [], lastMessageAt: 1, isSpam: false, updatedAt: 1 };
      const last = (guid: string, isFromMe = false) => ({ guid, text: guid, dateCreated: 1, isFromMe, senderName: null, hasAttachments: false });
      const row = { edited: false, retracted: false, isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 1, text: "x", dateCreated: 1 };
      const imessage = (conversationId: ConversationId, guid: string, sender: string | null, extra = {}) => ctx.db.insert("comma_messages", {
        ...row, platform: "imessage", conversationId, guid, isFromMe: sender === null, ...(sender ? { sender: { address: sender, name: null } } : {}),
        imessage: { chatGuid: "c", service: "iMessage", error: 0, isAssociatedMessage: false }, ...extra,
      });
      const conversation = (conversationKey: string, isGroup: boolean, lastMessage?: ReturnType<typeof last> & { senderAddress?: string | null }) =>
        ctx.db.insert("comma_conversations", { ...base, platform: "imessage", conversationKey, isGroup, ...(lastMessage ? { lastMessage } : {}) });

      const dm = await conversation("dm:mae", false, last("dm-1"));
      await imessage(dm, "dm-1", MAE);
      const groupChat = await conversation("g:crew", true, last("g-1"));
      await imessage(groupChat, "g-1", `${SAM} (smsfp)`);
      const mine = await conversation("g:mine", true, last("mine-1", true));
      await imessage(mine, "mine-1", "+15550000000", { isFromMe: true });
      const retracted = await conversation("g:unsent", true, last("unsent-1"));
      await imessage(retracted, "unsent-1", MAE, { retracted: true });
      const unbacked = await conversation("g:snapshot", true, last("snapshot-1"));
      const empty = await conversation("dm:empty", false);
      const stamped = await conversation("g:stamped", true, { ...last("stamped-1"), senderAddress: "kept" });
      await imessage(stamped, "stamped-1", SAM);
      const email = await ctx.db.insert("comma_conversations", { ...base, platform: "gmail", accountId: gmail, conversationKey: "gm:t1",
        kind: "emailThread", isGroup: true, unlisted: true, lastMessage: last("gm-1") });
      await ctx.db.insert("comma_messages", { ...row, platform: "gmail", accountId: gmail, conversationId: email, guid: "gm-1", isFromMe: false,
        sender: { address: "ana@example.com", name: "Ana" } });
      return { dm, groupChat, mine, retracted, unbacked, empty, stamped, email };
    });
    const senders = () => t.run(async (ctx) => Object.fromEntries(await Promise.all(Object.entries(ids).map(async ([name, id]) =>
      [name, (await ctx.db.get(id))?.lastMessage?.senderAddress]))));

    expect(await t.action(internal.comma.migrations.runLastMessageSendersBackfill, { dryRun: true })).toEqual({ scanned: 8, changed: 6 });
    expect((await senders()).groupChat).toBeUndefined();

    expect(await t.action(internal.comma.migrations.runLastMessageSendersBackfill, { dryRun: false, limit: 3 })).toEqual({ scanned: 8, changed: 6 });
    expect(await senders()).toEqual({
      dm: MAE, groupChat: `${SAM} (smsfp)`, mine: null, retracted: MAE, unbacked: null, empty: undefined, stamped: "kept", email: "ana@example.com",
    });
    expect(await preview(t, ids.groupChat)).toEqual({ guid: "g-1", text: "g-1", dateCreated: 1, isFromMe: false, senderName: null, hasAttachments: false,
      senderAddress: `${SAM} (smsfp)` });

    expect(await t.action(internal.comma.migrations.runLastMessageSendersBackfill, { dryRun: false })).toEqual({ scanned: 8, changed: 0 });
    expect(await t.action(internal.comma.migrations.runLastMessageSendersBackfill, { dryRun: true })).toEqual({ scanned: 8, changed: 0 });
  });
});
