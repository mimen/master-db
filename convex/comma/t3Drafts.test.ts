import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { PROFILES } from "../../apps/imsg/shared/platform-profile";
import type { Doc, Id } from "../_generated/dataModel";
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

const ROUTES = ["upload-url", "read", "history", "status", "replies", "prepare", "update", "send", "discard"] as const;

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
    attachments: [{ filename: "plan.txt" }], baseline: { messageId: null, at: null }, direct: true,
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

  test("409 over another bot's or agent chat's draft unless forced, while same bot updates in place", async () => {
    const { call, conversationId, drafts, t } = await setup();
    expect((await call("prepare", { to: conversationId, text: "Pluto reply", note: "Pluto PLUTO-12" })).status).toBe(200);

    // Different bot rejected with 409 and existingNote; existing draft untouched.
    expect(await call("prepare", { to: conversationId, text: "Sav reply", note: "SAV-1" })).toEqual({
      status: 409,
      body: { error: "agent_draft", existingNote: "Pluto PLUTO-12" },
    });
    expect((await drafts())[0]).toMatchObject({ text: "Pluto reply", note: "Pluto PLUTO-12" });

    // Same bot (same or different item number) succeeds without force.
    expect((await call("prepare", { to: conversationId, text: "Pluto v2", note: "PLUTO-12" })).status).toBe(200);
    expect((await call("prepare", { to: conversationId, text: "Pluto v3", note: "PLUTO-14" })).status).toBe(200);
    expect((await drafts())[0]).toMatchObject({ text: "Pluto v3", note: "PLUTO-14" });

    // Unlabelled note cannot overwrite a bot-owned draft without force.
    expect(await call("prepare", { to: conversationId, text: "Unlabelled" })).toEqual({
      status: 409,
      body: { error: "agent_draft", existingNote: "PLUTO-14" },
    });

    // Force succeeds across bots.
    expect((await call("prepare", { to: conversationId, text: "WV reply", note: "WV-29", force: true })).status).toBe(200);
    expect((await drafts())[0]).toMatchObject({ text: "WV reply", note: "WV-29" });

    // In-app agent chat draft without note returns 409 without existingNote.
    const chatId = await t.run((ctx) => ctx.db.insert("comma_agent_chats", {
      conversationId, state: "idle", model: "m", effort: "high", createdAt: 1, updatedAt: 1,
    }));
    await t.run(async (ctx) => {
      const [row] = await ctx.db.query("comma_drafts").collect();
      await ctx.db.patch(row!._id, { text: "In-app draft", note: undefined, agentChatId: chatId });
    });
    expect(await call("prepare", { to: conversationId, text: "CLI reply", note: "SAV-1" })).toEqual({
      status: 409,
      body: { error: "agent_draft" },
    });
    expect((await call("prepare", { to: conversationId, text: "CLI reply", note: "SAV-1", force: true })).status).toBe(200);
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

  test("a follow-up on the user's own email to several people names everyone the send goes to", async () => {
    const { t, call, conversationId, outbox } = await gmailThread();
    const DANA = "dana@agency.test";
    await t.run(async (ctx) => {
      const thread = (await ctx.db.get(conversationId))!;
      await ctx.db.insert("comma_messages", {
        platform: "gmail", accountId: thread.accountId, guid: "m2", conversationId, dateCreated: 3, isFromMe: true, text: "x", subject: "Doors",
        edited: false, retracted: false, isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 0,
        gmail: { from: { address: MAILBOX, name: "Milad" }, to: [{ address: SAM, name: "Sam Lee" }, { address: DANA, name: null }], cc: [], bulk: false },
      });
    });
    const { body } = await call("prepare", { to: conversationId, text: "Any news?" });
    const prepared = body as unknown as Prepared;
    await call("send", { conversationId, draftId: prepared.draftId, text: "Any news?", baseUpdatedAt: prepared.updatedAt, clientKey: "g" });
    expect((await outbox())[0]?.payload).toMatchObject({ email: { to: ["Sam Lee <sam@venue.test>", DANA], cc: [] } });
    expect(body.recipient).toMatchObject({ address: `${SAM}, ${DANA}` });
  });

  test("without an override the reply subject is Comma's", async () => {
    const { call, conversationId, outbox } = await gmailThread();
    const prepared = (await call("prepare", { to: conversationId, text: "ok" })).body as unknown as Prepared;
    await call("send", { conversationId, draftId: prepared.draftId, text: "ok", baseUpdatedAt: prepared.updatedAt, clientKey: "g" });
    expect((await outbox())[0]?.payload).toMatchObject({ email: { subject: "Re: Doors" } });
  });
});

describe("slack attachments", () => {
  async function slackDm() {
    const ctx = await setup();
    const conversationId = await ctx.t.run(async (db) => {
      const accountId = await db.db.insert("comma_accounts", {
        platform: "slack", externalId: "T1", label: "AUF", selfHandles: ["slack:U0ME"], health: "ok", createdAt: 1,
      });
      return await db.db.insert("comma_conversations", {
        platform: "slack", accountId, conversationKey: "im:D1", kind: "dm", displayName: "Sam Lee", isGroup: false,
        participants: [{ address: "slack:U0SAM", name: "Sam Lee" }], lastMessageAt: 2, isSpam: false, updatedAt: 1,
        slack: { channel: "D1" },
      });
    });
    return { ...ctx, conversationId };
  }

  test("Slack draft with caption + PNG + ZIP sends ONE sendAttachment with extraFiles and retries cleanly", async () => {
    const { t, call, conversationId, outbox, store } = await slackDm();
    const pngId = await store("png");
    const zipId = await store("zip");
    const prepared = await call("prepare", {
      to: conversationId,
      text: "Updated assets",
      attachments: [
        { storageId: pngId, filename: "flyer.png", mimeType: "image/png" },
        { storageId: zipId, filename: "deliverables.zip", mimeType: "application/zip" },
      ],
    });
    expect(prepared.status).toBe(200);
    const card = prepared.body as unknown as Prepared & { baseline: { messageId: string | null; at: number | null } };
    const args = { conversationId, draftId: card.draftId, text: "Updated assets", baseUpdatedAt: card.updatedAt, clientKey: "sl-1", baseline: card.baseline };
    expect((await call("send", args)).body).toEqual({ status: "queued" });
    expect((await outbox()).map((row) => [row.clientKey, row.payload])).toEqual([
      ["sl-1", {
        kind: "sendAttachment",
        storageId: pngId,
        filename: "flyer.png",
        mimeType: "image/png",
        caption: "Updated assets",
        isAudioMessage: false,
        extraFiles: [{ storageId: zipId, filename: "deliverables.zip", mimeType: "application/zip" }],
      }],
    ]);

    // A failed Slack sendAttachment retries preserving extraFiles and updating caption.
    await t.run(async (ctx) => {
      const [row] = await ctx.db.query("comma_outbox").collect();
      await ctx.db.patch(row!._id, { status: "failed", error: "Slack file upload failed" });
    });
    expect((await call("send", { ...args, text: "Revised caption", attempt: 2 })).body).toEqual({ status: "queued" });
    expect((await outbox()).map((row) => [row.clientKey, row.payload])).toEqual([
      ["sl-1", {
        kind: "sendAttachment",
        storageId: pngId,
        filename: "flyer.png",
        mimeType: "image/png",
        caption: "Updated assets",
        isAudioMessage: false,
        extraFiles: [{ storageId: zipId, filename: "deliverables.zip", mimeType: "application/zip" }],
      }],
      ["sl-1:retry:2", {
        kind: "sendAttachment",
        storageId: pngId,
        filename: "flyer.png",
        mimeType: "image/png",
        caption: "Revised caption",
        isAudioMessage: false,
        extraFiles: [{ storageId: zipId, filename: "deliverables.zip", mimeType: "application/zip" }],
      }],
    ]);
  });

  test("prepare returns HTTP 422 before recording uploads when a platform disables attachments", async () => {
    const { t, call, conversationId, drafts, store } = await slackDm();
    const pngId = await store("png");
    const original = PROFILES.slack.features.attachments;
    PROFILES.slack.features.attachments = { ...original, services: [], soon: "Not in Comma's Slack yet" };
    try {
      const res = await call("prepare", {
        to: conversationId,
        text: "with file",
        attachments: [{ storageId: pngId, filename: "flyer.png", mimeType: "image/png" }],
      });
      expect(res.status).toBe(422);
      expect(String(res.body.error)).toContain("Not in Comma's Slack yet");
      expect(await drafts()).toEqual([]);
      expect(await t.run((ctx) => ctx.db.query("comma_uploads").collect())).toEqual([]);
    } finally {
      PROFILES.slack.features.attachments = original;
    }
  });
});

test("displayPhone formats a number for its region", () => {
  expect(displayPhone("+14155550142")).toBe("(415) 555-0142");
  expect(displayPhone("4155550142")).toBe("(415) 555-0142");
  expect(displayPhone("+442079460958")).toBe("+44 20 7946 0958");
  expect(displayPhone("12345")).toBe("12345");
});

describe("what became of a draft", () => {
  type Row = Partial<Doc<"comma_messages">>;
  const NONE = { messageId: null, at: null };

  async function drafted(text = "See you at 8") {
    const base = await setup();
    const { t, call, conversationId } = base;
    let guid = 0;
    const message = (dateCreated: number, row: Row = {}) => t.run((ctx) => ctx.db.insert("comma_messages", {
      platform: "imessage", guid: `m${++guid}`, conversationId, dateCreated, isFromMe: true, text: "x", edited: false, retracted: false, isGroupEvent: false,
      mentions: [], attachmentGuids: [], sourceVersion: 0, imessage: { chatGuid: "iMessage;-;+14155550142", service: "iMessage", error: 0, isAssociatedMessage: false }, ...row,
    }));
    await message(100, { isFromMe: false });
    const card = (await call("prepare", { to: conversationId, text })).body as unknown as Prepared & { baseline: { messageId: string; at: number } };
    const ids = { conversationId, draftId: card.draftId };
    const send = async (extra: Record<string, unknown> = {}) =>
      (await call("send", { ...ids, text, baseUpdatedAt: card.updatedAt, clientKey: "k", baseline: card.baseline, ...extra })).body as Record<string, unknown>;
    const status = async (extra: Record<string, unknown> = {}) =>
      ((await call("status", { items: [{ key: "c", ...ids, updatedAt: card.updatedAt, clientKey: "k", baseline: card.baseline, ...extra }] })).body.items as Record<string, unknown>[])[0]!;
    const settle = (clientKey: string, fields: Partial<Doc<"comma_outbox">>, sendState?: "failed" | "notSent") => t.run(async (ctx) => {
      const row = (await ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", clientKey)).unique())!;
      await ctx.db.patch(row._id, fields);
      const bubble = await ctx.db.query("comma_messages").withIndex("by_clientKey", (q) => q.eq("clientKey", clientKey)).unique();
      if (!bubble) return;
      if (sendState) await ctx.db.patch(bubble._id, { sendState });
      else if (fields.status === "sent") await ctx.db.delete(bubble._id);
    });
    return { ...base, message, card, ids, send, status, settle };
  }

  test("linked questions see only real external replies in Messages or Slack, even without a draft", async () => {
    const { t, call, conversationId, message, card, outbox } = await drafted();
    await t.run((ctx) => ctx.db.delete(card.draftId));
    const replies = async (since: number) => (await call("replies", { items: [{ conversationId, since }, { conversationId: "unknown", since }] })).body;
    await message(110);
    await message(120, { clientKey: "scheduled-x" });
    await message(130, { clientKey: "t3:comma-draft:1:2" });
    await message(140, { sendState: "sending" });
    await message(150, { retracted: true });
    await message(160, { isGroupEvent: true });
    await message(170, { sendState: "failed" });
    for (let i = 0; i < 25; i++) await message(180 + i, { isFromMe: false });
    expect(await replies(110)).toEqual({ items: [] });
    expect(await replies(100)).toEqual({ items: [{ conversationId, platform: "imessage", at: 110 }] });
    await t.run((ctx) => ctx.db.patch(conversationId, { platform: "slack" }));
    await message(210, { platform: "slack" });
    expect(await replies(110)).toEqual({ items: [{ conversationId, platform: "slack", at: 210 }] });
    await t.run((ctx) => ctx.db.patch(conversationId, { platform: "gmail" }));
    expect(await replies(100)).toEqual({ items: [] });
    expect(await outbox()).toEqual([]);
  });

  test("a card made before this change gets exactly the answers it got before", async () => {
    const { card, send, call, ids, message, settle } = await drafted();
    await message(200);
    expect(card.baseline).toMatchObject({ at: 100 });
    expect(await send({ baseline: undefined })).toEqual({ status: "queued" });
    await settle("k", { status: "failed", error: "refused" }, "failed");
    expect(await send({ baseline: undefined })).toEqual({ status: "queued" });
    expect((await call("update", { ...ids, text: "late" })).body).toEqual({ status: "gone" });
    expect((await call("discard", ids)).body).toEqual({ status: "gone" });
  });

  test("update and discard with baseUpdatedAt refuse to clobber a newer Comma edit or replacement draft", async () => {
    const { t, call, card, ids } = await drafted("Original T3 draft");
    await t.run((ctx) => ctx.db.patch(card.draftId, { text: "Edited in Comma", updatedAt: card.updatedAt + 50, source: "user" }));
    expect((await call("update", { ...ids, text: "Stale T3 overwrite", baseUpdatedAt: card.updatedAt })).body)
      .toEqual({ status: "changed", text: "Edited in Comma", updatedAt: card.updatedAt + 50 });
    expect((await call("discard", { ...ids, baseUpdatedAt: card.updatedAt })).body)
      .toEqual({ status: "changed", text: "Edited in Comma", updatedAt: card.updatedAt + 50 });
    expect((await t.run((ctx) => ctx.db.get(card.draftId)))?.text).toBe("Edited in Comma");
  });

  test("Gmail draft pins prepared recipients even if a third party replies before allowChanged send, and ignores retracted mail", async () => {
    const { t, call, outbox } = await setup();
    const gmailThread = await t.run(async (ctx) => {
      const accountId = await ctx.db.insert("comma_accounts", {
        platform: "gmail", externalId: "milad@example.test", label: "milad@example.test",
        selfHandles: ["milad@example.test"], health: "ok", createdAt: 1,
      });
      const convId = await ctx.db.insert("comma_conversations", {
        platform: "gmail", accountId, conversationKey: "t:multi", kind: "emailThread",
        gmail: { threadId: "multi", subject: "Booking", inInbox: true, bulk: false },
        displayName: "Booking", isGroup: true,
        participants: [{ address: "alice@example.test", name: "Alice" }, { address: "bob@example.test", name: "Bob" }],
        lastMessageAt: 200, isSpam: false, hasGroupPhoto: false, updatedAt: 200,
      });
      await ctx.db.insert("comma_messages", {
        platform: "gmail", accountId, guid: "gm-alice", conversationId: convId, dateCreated: 100,
        isFromMe: false, text: "Can we lock Friday?", edited: false, retracted: false, isGroupEvent: false,
        mentions: [], attachmentGuids: [], sourceVersion: 0,
        gmail: { from: { address: "alice@example.test", name: "Alice" }, to: [{ address: "milad@example.test", name: null }], cc: [], bulk: false },
      });
      await ctx.db.insert("comma_messages", {
        platform: "gmail", accountId, guid: "gm-retracted", conversationId: convId, dateCreated: 200,
        isFromMe: false, text: "Deleted message", edited: false, retracted: true, isGroupEvent: false,
        mentions: [], attachmentGuids: [], sourceVersion: 0,
        gmail: { from: { address: "charlie@example.test", name: "Charlie" }, to: [{ address: "milad@example.test", name: null }], cc: [], bulk: false },
      });
      return { convId, accountId };
    });

    const prepared = (await call("prepare", { to: gmailThread.convId, text: "Friday works!" })).body as unknown as Prepared & {
      recipient: { address: string };
      baseline: { messageId: string | null; at: number | null };
    };
    expect(prepared.recipient.address).toBe("alice@example.test");

    // Bob replies before Milad clicks Send anyway (allowChanged: true).
    await t.run((ctx) => ctx.db.insert("comma_messages", {
      platform: "gmail", accountId: gmailThread.accountId, guid: "gm-bob", conversationId: gmailThread.convId, dateCreated: 300,
      isFromMe: false, text: "Looping in", edited: false, retracted: false, isGroupEvent: false,
      mentions: [], attachmentGuids: [], sourceVersion: 0,
      gmail: { from: { address: "bob@example.test", name: "Bob" }, to: [{ address: "milad@example.test", name: null }], cc: [], bulk: false },
    }));

    const sent = (await call("send", {
      conversationId: gmailThread.convId, draftId: prepared.draftId, text: "Friday works!",
      baseUpdatedAt: prepared.updatedAt, clientKey: "gmail-pin-1", baseline: prepared.baseline, allowChanged: true,
    })).body;
    expect(sent).toEqual({ status: "queued" });
    expect(await outbox()).toMatchObject([{
      conversationId: gmailThread.convId,
      payload: { kind: "send", replyToGuid: "gm-alice", email: { to: ["Alice <alice@example.test>"] } },
    }]);
  });

  test("a send is only sent once the platform took it, and delivered once Messages says so", async () => {
    const { t, send, status, settle, message, call, ids } = await drafted();
    expect(await status()).toMatchObject({ draft: "current", delivery: null, mine: null, theirs: null, direct: true });
    expect(await send()).toEqual({ status: "queued" });
    expect(await status()).toMatchObject({ draft: "gone", delivery: { state: "sending", attempt: 1 }, mine: null });
    expect(await send()).toMatchObject({ status: "existing", delivery: { state: "sending" } });
    await settle("k", { status: "sent", resultGuid: "real" });
    expect(await status()).toMatchObject({ delivery: { state: "sent" } });
    // Its own copy in the conversation is not the user replying, whether or not Messages kept the key.
    const row = await message(300, { guid: "real" });
    expect(await status()).toMatchObject({ delivery: { state: "sent" }, mine: null });
    await t.run((ctx) => ctx.db.patch(row, { dateDelivered: 400 }));
    expect(await status()).toMatchObject({ delivery: { state: "delivered", at: 400 } });
    for (const route of ["update", "discard"]) {
      expect((await call(route, { ...ids, ...(route === "update" ? { text: "late" } : {}), clientKey: "k" })).body).toMatchObject({ status: "existing", delivery: { state: "delivered" } });
    }
  });

  test("a failed send can be tried again once per attempt, with new words, and an uncertain one never", async () => {
    const { t, send, status, settle, outbox, message } = await drafted();
    await send();
    await settle("k", { status: "failed", error: "not sent: nothing picked it up in time" }, "notSent");
    expect(await status()).toMatchObject({ delivery: { state: "failed", attempt: 1, reason: "Nothing picked it up in time" }, mine: null });
    expect(await send()).toMatchObject({ status: "existing", delivery: { state: "failed" } });
    expect(await send({ attempt: 3 })).toMatchObject({ status: "existing" });
    expect(await send({ attempt: 2, text: "See you at 9" })).toEqual({ status: "queued" });
    expect(await send({ attempt: 2, text: "See you at 9" })).toMatchObject({ status: "existing", delivery: { state: "sending", attempt: 2 } });
    expect((await outbox()).map((row) => [row.clientKey, row.payload])).toEqual([
      ["k", { kind: "send", text: "See you at 8" }], ["k:retry:2", { kind: "send", text: "See you at 9" }],
    ]);
    // One bubble: the retry's, in the stranded one's place.
    expect((await t.run((ctx) => ctx.db.query("comma_messages").collect())).filter((row) => row.sendState).map((row) => row.text)).toEqual(["See you at 9"]);
    await settle("k:retry:2", { status: "unknown", error: "timed out" }, "failed");
    expect(await status()).toMatchObject({ delivery: { state: "unknown", attempt: 2 } });
    expect(await send({ attempt: 3 })).toMatchObject({ status: "existing", delivery: { state: "unknown" } });
    expect(await outbox()).toHaveLength(2);
    // Its copy turning up settles it.
    await message(Date.now(), { text: "See you at 9" });
    expect(await status()).toMatchObject({ delivery: { state: "sent" } });
  });

  test("Messages failing a send it had accepted is a failure", async () => {
    const { send, status, settle, message } = await drafted();
    await send();
    await settle("k", { status: "sent", resultGuid: "real" });
    await message(300, { guid: "real", imessage: { chatGuid: "iMessage;-;+14155550142", service: "iMessage", error: 22, isAssociatedMessage: false } });
    expect(await status()).toMatchObject({ delivery: { state: "failed", attempt: 1 }, mine: null });
    expect(await send({ attempt: 2 })).toEqual({ status: "queued" });
  });

  test("a send already retried in Comma is not sent again from T3", async () => {
    const { t, send, status, settle, outbox } = await drafted();
    await send();
    await settle("k", { status: "failed", error: "refused" }, "failed");
    await t.run(async (ctx) => {
      const bubble = await ctx.db.query("comma_messages").withIndex("by_clientKey", (q) => q.eq("clientKey", "k")).unique();
      await ctx.db.delete(bubble!._id);
    });
    expect(await status()).toMatchObject({ delivery: { state: "unknown", reason: "Already retried in Comma" } });
    expect(await send({ attempt: 2 })).toMatchObject({ status: "existing", delivery: { state: "unknown" } });
    expect(await outbox()).toHaveLength(1);
  });

  test("only the files that failed go again", async () => {
    const { call, conversationId, store, outbox, t } = await setup();
    const files = await Promise.all(["a", "b"].map(async (name) => ({ storageId: await store(name), filename: `${name}.txt`, mimeType: "text/plain" })));
    const card = (await call("prepare", { to: conversationId, text: "here", attachments: files })).body as unknown as Prepared;
    const args = { conversationId, draftId: card.draftId, text: "here", baseUpdatedAt: card.updatedAt, clientKey: "f", baseline: NONE };
    await call("send", args);
    await t.run(async (ctx) => {
      const [a, b] = await ctx.db.query("comma_outbox").collect();
      await ctx.db.patch(a!._id, { status: "sent" });
      await ctx.db.patch(b!._id, { status: "failed", error: "refused" });
    });
    expect((await call("send", { ...args, attempt: 2 })).body).toEqual({ status: "queued" });
    expect((await outbox()).map((row) => row.clientKey)).toEqual(["f", "f:1", "f:1:retry:2"]);
    expect((await call("send", { ...args, attempt: 2 })).body).toMatchObject({ status: "existing", delivery: { state: "sending", attempt: 2 } });
  });

  test("nothing goes into a conversation that moved on until the card says so", async () => {
    const { send, status, message, drafts, outbox } = await drafted();
    await message(200, { isFromMe: false, sender: { address: "+14155550142", name: "Alex" } });
    expect(await status()).toMatchObject({ draft: "current", mine: null, theirs: { at: 200, senderName: "Alex" } });
    expect(await send()).toEqual({ status: "conversation_changed", by: "them", at: 200, senderName: "Alex" });
    await message(300);
    expect(await status()).toMatchObject({ mine: { at: 300 }, theirs: { at: 200 } });
    expect(await send()).toEqual({ status: "conversation_changed", by: "me", at: 300 });
    expect(await outbox()).toEqual([]);
    expect(await drafts()).toHaveLength(1);
    expect(await send({ allowChanged: true })).toEqual({ status: "queued" });
  });

  test.each<[string, number, Row]>([
    ["an old message that synced late", 50, {}],
    ["a reaction Comma could not fold", 200, { imessage: { chatGuid: "c", service: "iMessage", error: 0, isAssociatedMessage: true } }],
    ["an unsent message", 200, { retracted: true }],
    ["a group event", 200, { isGroupEvent: true }],
    ["a message that failed", 200, { imessage: { chatGuid: "c", service: "iMessage", error: 22, isAssociatedMessage: false } }],
    ["a send stuck in Comma", 200, { sendState: "failed" }],
    ["a scheduled message firing", 200, { clientKey: "scheduled-1" }],
  ])("%s is not a reply", async (_, at, row) => {
    const { send, status, message } = await drafted();
    await message(at, row);
    expect(await status()).toMatchObject({ mine: null, theirs: null });
    expect(await send()).toEqual({ status: "queued" });
  });

  test("the draft going out from Comma's own composer counts as the user's reply at once", async () => {
    const { t, card, status, message } = await drafted();
    await message(200, { sendState: "queued", clientKey: "composer" });
    expect(await status()).toMatchObject({ draft: "current", mine: null });
    await t.run((ctx) => ctx.db.delete(card.draftId));
    expect(await status()).toMatchObject({ draft: "gone", mine: { at: 200 }, delivery: null });
  });

  test("a newer agent draft replaces the card; the user's edit in Comma only marks it edited", async () => {
    const { t, card, status, call, conversationId } = await drafted();
    await t.run((ctx) => ctx.db.patch(card.draftId, { text: "mine", source: "user", updatedAt: card.updatedAt + 5 }));
    expect(await status()).toMatchObject({ draft: "current", edited: true });
    vi.spyOn(Date, "now").mockReturnValue(card.updatedAt + 10);
    await call("prepare", { to: conversationId, text: "another bot's", force: true });
    expect(await status()).toMatchObject({ draft: "replaced", edited: false });
  });

  test("read counts what came in after the draft was written, and a channel is never direct", async () => {
    const { t, card, call, ids, message, conversationId, status } = await drafted();
    await message(card.updatedAt + 1_000, { isFromMe: false });
    const read = (await call("read", { ...ids, updatedAt: card.updatedAt, recipientAddress: "(415) 555-0142" })).body;
    expect(read.baseline).toEqual(card.baseline);
    await t.run((ctx) => ctx.db.patch(conversationId, { kind: "channel" }));
    expect((await status()).direct).toBe(false);
  });

  test("status answers a full batch in order, and one unknown card fails no other", async () => {
    const { call, ids, card } = await drafted();
    const items = Array.from({ length: 200 }, (_, i) => ({ key: String(i), ...ids, ...(i === 7 ? { conversationId: "nope" } : {}), baseline: card.baseline }));
    const { status, body } = await call("status", { items });
    expect(status).toBe(200);
    const answers = body.items as { key: string; draft: string }[];
    expect(answers.map((item) => item.key)).toEqual(items.map((item) => item.key));
    expect(answers.filter((item) => item.draft === "gone").map((item) => item.key)).toEqual(["7"]);
    expect((await call("status", { items: [...items, items[0]] })).status).toBe(400);
    expect((await call("status", {})).status).toBe(400);
  });
});
