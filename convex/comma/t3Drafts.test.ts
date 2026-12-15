import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { displayPhone } from "./t3Drafts";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);
const SECRET = "t3-secret";
const SAM = "sam@venue.test";
const MAILBOX = "milad@mail.test";
const previous = process.env.COMMA_T3_SECRET;

beforeEach(() => {
  process.env.COMMA_T3_SECRET = SECRET;
  // A queued send wakes its lane on a timer; held, it never runs after the test's transaction is gone.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (previous === undefined) delete process.env.COMMA_T3_SECRET;
  else process.env.COMMA_T3_SECRET = previous;
});

const ROUTES = ["upload-url", "read", "history", "prepare", "update", "send", "discard"] as const;

async function setup() {
  const t = convexTest(schema, modules);
  const conversationId = await t.run((ctx) => ctx.db.insert("comma_conversations", {
    platform: "imessage", conversationKey: "dm:+14155550142", primaryChatGuid: "iMessage;-;+14155550142", chatGuids: ["iMessage;-;+14155550142"],
    displayName: "Alex", isGroup: false, participants: [{ address: "+14155550142", name: null }], lastMessageAt: 1, isSpam: false, updatedAt: 1,
  }));
  await t.run((ctx) => ctx.db.insert("comma_chat_aliases", { platform: "imessage", chatGuid: "iMessage;-;+14155550142", conversationId, service: "iMessage" }));
  const call = async (route: string, body: unknown, token: string | null = SECRET) => {
    const response = await t.fetch(`/comma/t3-drafts/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> & { [key: string]: never } };
  };
  const drafts = () => t.run((ctx) => ctx.db.query("comma_drafts").collect());
  const outbox = () => t.run((ctx) => ctx.db.query("comma_outbox").collect());
  const store = (text: string) => t.run((ctx) => ctx.storage.store(new Blob([text], { type: "text/plain" })));
  return { t, conversationId, call, drafts, outbox, store };
}

type Prepared = { conversationId: Id<"comma_conversations">; draftId: Id<"comma_drafts">; updatedAt: number };

describe("auth", () => {
  test.each(ROUTES)("%s: 401 on a missing or wrong token, 503 when the secret is unset", async (route) => {
    const { call } = await setup();
    expect((await call(route, {}, null)).status).toBe(401);
    expect((await call(route, {}, "wrong")).status).toBe(401);
    delete process.env.COMMA_T3_SECRET;
    expect((await call(route, {})).status).toBe(503);
  });

  test("upload-url answers a URL", async () => {
    const { call } = await setup();
    const { status, body } = await call("upload-url", {});
    expect(status).toBe(200);
    expect(typeof body.uploadUrl).toBe("string");
  });
});

test("history pages only the current card's visible conversation without changing its read state", async () => {
  const { call, drafts, outbox, conversationId, t } = await setup();
  const { draftId, updatedAt } = (await call("prepare", { to: conversationId, text: "reply" })).body as unknown as Prepared;
  const args = { conversationId, draftId, updatedAt };
  const before = await drafts();
  const other = await t.run(async (ctx) => {
    const other = await ctx.db.insert("comma_conversations", {
      platform: "imessage", conversationKey: "other", displayName: "Other", isGroup: false, participants: [], lastMessageAt: 1, isSpam: false, updatedAt: 1,
    });
    for (let i = 1; i <= 24; i++) {
      await ctx.db.insert("comma_messages", {
        guid: String(i), conversationId: i === 24 ? other : conversationId, dateCreated: i, isFromMe: i % 2 === 0,
        text: String(i), edited: false, retracted: i === 23, isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 0,
      });
    }
    return other;
  });
  expect((await call("history", { ...args, conversationId: other })).status).toBe(412);
  expect((await call("history", { ...args, updatedAt: updatedAt - 1 })).status).toBe(412);
  const page = (await call("history", args)).body;
  expect(page.messages).toHaveLength(20);
  expect(page.messages).toMatchObject(Array.from({ length: 20 }, (_, i) => ({ text: String(i + 3), sentAt: i + 3, isFromMe: i % 2 === 1 })));
  const older = await call("history", { ...args, cursor: page.nextCursor });
  expect(older.body.messages).toMatchObject([{ text: "1" }, { text: "2" }]);
  expect(older.body.nextCursor).toBeUndefined();
  expect(await drafts()).toEqual(before);
  expect(await outbox()).toEqual([]);
  expect(await t.run((ctx) => ctx.db.query("comma_conversation_state").collect())).toEqual([]);
});

test("read returns only the exact current agent draft without rewriting or sending", async () => {
  const { call, drafts, outbox, conversationId, store, t } = await setup();
  const storageId = await store("plan");
  const { draftId, updatedAt } = (await call("prepare", {
    to: conversationId, text: " Exact ", note: "private", attachments: [{ storageId, filename: "plan.txt", mimeType: "text/plain" }],
  })).body as unknown as Prepared;
  const before = await drafts();
  const args = { conversationId, draftId, updatedAt, recipientAddress: "(415) 555-0142" };
  expect(await call("read", args)).toEqual({ status: 200, body: {
    conversationId, draftId, updatedAt, source: "agent", text: " Exact ", platform: "imessage",
    recipient: { name: args.recipientAddress, address: args.recipientAddress }, path: `/c/${conversationId}`,
    attachments: [{ filename: "plan.txt" }],
  } });
  const other = await t.run((ctx) => ctx.db.insert("comma_drafts", { conversationId, text: "other", source: "agent", updatedAt }));
  await t.run((ctx) => ctx.db.delete(other));
  for (const change of [{ draftId: other }, { updatedAt: updatedAt + 1 }, { recipientAddress: "another" }]) {
    expect(await call("read", { ...args, ...change })).toEqual({ status: 412, body: { error: "draft_mismatch" } });
  }
  expect((await call("read", { ...args, force: true })).status).toBe(400);
  expect(await drafts()).toEqual(before);
  await t.run((ctx) => ctx.db.patch(draftId, { source: "user" }));
  expect((await call("read", args)).status).toBe(412);
  expect(await outbox()).toEqual([]);
});

describe("prepare", () => {
  test("places an agent draft, records its files, and names the recipient as Comma shows them", async () => {
    const { t, call, conversationId, drafts, store } = await setup();
    const storageId = await store("plan");
    const { status, body } = await call("prepare", {
      to: "(415) 555-0142", text: "Sounds good", note: "why", attachments: [{ storageId, filename: "plan.txt", mimeType: "text/plain" }],
    });
    expect(status).toBe(200);
    expect(body).toMatchObject({
      conversationId, platform: "imessage", recipient: { name: "(415) 555-0142", address: "(415) 555-0142" },
      attachments: [{ filename: "plan.txt" }], path: `/c/${conversationId}`,
    });
    expect(body.subject).toBeUndefined();
    const [draft] = await drafts();
    expect(draft).toMatchObject({ _id: body.draftId, text: "Sounds good", note: "why", source: "agent", updatedAt: body.updatedAt });
    expect(draft!.attachments).toEqual([{ storageId, filename: "plan.txt", mimeType: "text/plain", size: 4 }]);
    expect(await t.run((ctx) => ctx.db.query("comma_uploads").collect())).toHaveLength(1);
    // A chat GUID and the conversation id reach the same conversation.
    expect((await call("prepare", { to: "iMessage;-;+14155550142", text: "again" })).body.conversationId).toBe(conversationId);
    expect((await call("prepare", { to: conversationId, text: "again" })).body.conversationId).toBe(conversationId);
  });

  test("404 for no conversation, 409 over the user's draft unless forced, 400 on a bad body", async () => {
    const { call, conversationId, t } = await setup();
    expect(await call("prepare", { to: "+15559990000", text: "hi" })).toEqual({ status: 404, body: { error: "no_conversation" } });
    expect((await call("prepare", { to: "abcdefghijklmnopqrstuvwxyz12", text: "hi" })).status).toBe(404);
    await t.run((ctx) => ctx.db.insert("comma_drafts", { conversationId, text: "mine", updatedAt: 1, source: "user" }));
    expect(await call("prepare", { to: conversationId, text: "hi" })).toEqual({ status: 409, body: { error: "user_draft" } });
    expect((await call("prepare", { to: conversationId, text: "hi", force: true })).status).toBe(200);
    expect((await call("prepare", { to: conversationId })).status).toBe(400);
    expect((await call("prepare", { to: conversationId, text: " " })).status).toBe(400);
    expect((await call("prepare", { to: conversationId, text: "hi", extra: 1 })).status).toBe(400);
  });
});

describe("update and discard", () => {
  test("an edit is the user's; a draft that is gone says so", async () => {
    const { call, drafts } = await setup();
    const prepared = (await call("prepare", { to: "+14155550142", text: "draft" })).body as unknown as Prepared;
    const now = vi.spyOn(Date, "now").mockReturnValue(prepared.updatedAt + 10);
    const saved = await call("update", { conversationId: prepared.conversationId, draftId: prepared.draftId, text: "edited" });
    expect(saved).toEqual({ status: 200, body: { status: "saved", updatedAt: prepared.updatedAt + 10 } });
    expect((await drafts())[0]).toMatchObject({ text: "edited", source: "user" });
    now.mockRestore();
    const ids = { conversationId: prepared.conversationId, draftId: prepared.draftId };
    expect((await call("discard", ids)).body).toEqual({ status: "discarded" });
    expect(await drafts()).toEqual([]);
    expect((await call("discard", ids)).body).toEqual({ status: "gone" });
    expect((await call("update", { ...ids, text: "late" })).body).toEqual({ status: "gone" });
  });
});

describe("send", () => {
  test("queues the composer's send once, takes the draft away and settles the agent chat that wrote it", async () => {
    const { t, call, drafts, outbox } = await setup();
    const prepared = (await call("prepare", { to: "+14155550142", text: "draft" })).body as unknown as Prepared;
    const chatId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("comma_agent_chats", { conversationId: prepared.conversationId, state: "idle", model: "m", effort: "high", createdAt: 1, updatedAt: 1 });
      await ctx.db.patch(prepared.draftId, { agentChatId: id });
      return id;
    });
    const args = { conversationId: prepared.conversationId, draftId: prepared.draftId, text: " sent text ", baseUpdatedAt: prepared.updatedAt, clientKey: "k1" };
    expect((await call("send", args)).body).toEqual({ status: "queued" });
    expect((await call("send", args)).body).toEqual({ status: "queued" });
    const rows = await outbox();
    expect(rows.map((row) => [row.clientKey, row.payload])).toEqual([["k1", { kind: "send", text: "sent text" }]]);
    expect(await drafts()).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(chatId)))?.settledAt).toBeTypeOf("number");
    expect((await call("send", { ...args, clientKey: "k2" })).body).toEqual({ status: "gone" });
  });

  test("a draft changed in Comma since T3 read it sends nothing", async () => {
    const { t, call, outbox } = await setup();
    const prepared = (await call("prepare", { to: "+14155550142", text: "draft" })).body as unknown as Prepared;
    await t.run((ctx) => ctx.db.patch(prepared.draftId, { text: "typed in Comma", updatedAt: prepared.updatedAt + 5 }));
    const result = await call("send", { conversationId: prepared.conversationId, draftId: prepared.draftId, text: "draft", baseUpdatedAt: prepared.updatedAt, clientKey: "k" });
    expect(result.body).toEqual({ status: "changed", text: "typed in Comma", updatedAt: prepared.updatedAt + 5 });
    expect(await outbox()).toEqual([]);
  });

  test("files go as the composer sends them: one command each, the text riding the first", async () => {
    const { call, outbox, store } = await setup();
    const [a, b] = [await store("a"), await store("b")];
    const prepared = (await call("prepare", {
      to: "+14155550142", text: "here", attachments: [{ storageId: a, filename: "a.txt", mimeType: "text/plain" }, { storageId: b, filename: "b.txt", mimeType: "text/plain" }],
    })).body as unknown as Prepared;
    await call("send", { conversationId: prepared.conversationId, draftId: prepared.draftId, text: "here", baseUpdatedAt: prepared.updatedAt, clientKey: "f" });
    expect((await outbox()).map((row) => [row.clientKey, row.payload])).toEqual([
      ["f", { kind: "sendAttachment", storageId: a, filename: "a.txt", mimeType: "text/plain", caption: "here", isAudioMessage: false }],
      ["f:1", { kind: "sendAttachment", storageId: b, filename: "b.txt", mimeType: "text/plain", isAudioMessage: false }],
    ]);
  });
});

describe("gmail", () => {
  async function gmailThread() {
    const ctx = await setup();
    const conversationId = await ctx.t.run(async (db) => {
      const accountId = await db.db.insert("comma_accounts", { platform: "gmail", externalId: MAILBOX, label: MAILBOX, selfHandles: [MAILBOX], health: "ok", createdAt: 1 });
      const id = await db.db.insert("comma_conversations", {
        platform: "gmail", accountId, conversationKey: "t-doors", kind: "emailThread", displayName: "Sam Lee", isGroup: false,
        participants: [{ address: SAM, name: "Sam Lee" }], lastMessageAt: 2, isSpam: false, updatedAt: 1, unlisted: true,
        gmail: { threadId: "t-doors", subject: "Doors", inInbox: true, bulk: false },
      });
      const message = (guid: string, dateCreated: number, isFromMe: boolean, gmail: { from: { address: string; name: string | null }; to: { address: string; name: string | null }[]; cc: { address: string; name: string | null }[] }) =>
        db.db.insert("comma_messages", {
          platform: "gmail", accountId, guid, conversationId: id, dateCreated, isFromMe, text: "x", subject: "Doors", edited: false, retracted: false,
          isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 0, gmail: { ...gmail, bulk: false },
        });
      await message("m0", 1, true, { from: { address: MAILBOX, name: "Milad" }, to: [{ address: SAM, name: "Sam Lee" }], cc: [] });
      await message("m1", 2, false, { from: { address: SAM, name: "Sam Lee" }, to: [{ address: MAILBOX, name: null }], cc: [{ address: "pat@agency.test", name: null }] });
      return id;
    });
    return { ...ctx, conversationId };
  }

  test("prepare answers the reply subject and recipient; send queues the composer's email with a subject override", async () => {
    const { call, conversationId, outbox, store } = await gmailThread();
    const storageId = await store("pdf");
    const { body } = await call("prepare", { to: conversationId, text: "8 works", attachments: [{ storageId, filename: "a.pdf", mimeType: "application/pdf" }] });
    expect(body).toMatchObject({ platform: "gmail", subject: "Re: Doors", recipient: { name: SAM, address: SAM } });
    const prepared = body as unknown as Prepared;
    const sent = await call("send", { conversationId, draftId: prepared.draftId, text: "8 works", subject: "Re: Doors at 8", baseUpdatedAt: prepared.updatedAt, clientKey: "g" });
    expect(sent.body).toEqual({ status: "queued" });
    expect((await outbox())[0]?.payload).toEqual({
      kind: "send", text: "8 works", replyToGuid: "m1",
      email: { to: ["Sam Lee <sam@venue.test>"], cc: [], subject: "Re: Doors at 8", attachments: [{ storageId, filename: "a.pdf", mimeType: "application/pdf" }] },
    });
  });

  test("without an override the reply subject is Comma's", async () => {
    const { call, conversationId, outbox } = await gmailThread();
    const prepared = (await call("prepare", { to: conversationId, text: "ok" })).body as unknown as Prepared;
    await call("send", { conversationId, draftId: prepared.draftId, text: "ok", baseUpdatedAt: prepared.updatedAt, clientKey: "g" });
    expect((await outbox())[0]?.payload).toMatchObject({ email: { subject: "Re: Doors" } });
  });
});

test("displayPhone formats a number for its region", () => {
  expect(displayPhone("+14155550142")).toBe("(415) 555-0142");
  expect(displayPhone("4155550142")).toBe("(415) 555-0142");
  expect(displayPhone("+442079460958")).toBe("+44 20 7946 0958");
  expect(displayPhone("12345")).toBe("12345");
});
