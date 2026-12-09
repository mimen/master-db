import { makeFunctionReference, type FunctionReference } from "convex/server";
import { convexTest, type TestConvex } from "convex-test";
import { describe, expect, test } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ALLOWED_EMAIL } from "../_lib/authed";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { namePerson } from "./testModules.vitest";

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

test("a list names a group's inbound sender from the stored address, without the message row", async () => {
  const t = convexTest(schema, modules);
  const id = await group(t);
  await t.mutation(internal.comma.internal.upsertMessages, { messages: [message(id, "m1", 2000, `${MAE} (smsfp)`)] });
  await t.run(async (ctx) => {
    await namePerson(ctx, MAE, "Mae Patel");
    for (const row of await ctx.db.query("comma_messages").collect()) await ctx.db.delete(row._id);
  });
  const authed = t.withIdentity({ email: ALLOWED_EMAIL });
  const listed = (await authed.query(api.comma.queries.listConversations, { paginationOpts: { numItems: 5, cursor: null } })).page;
  expect(listed.map((row) => row.lastMessage)).toEqual([
    { guid: "m1", text: "m1", dateCreated: 2000, isFromMe: false, senderName: "Mae Patel", hasAttachments: false },
  ]);
});
