import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ALLOWED_EMAIL } from "../_lib/authed";
import schema from "../schema";
import type { AgentEntry } from "../schema/comma/validators";

import { commaModules, namePerson } from "./testModules.vitest";

const modules = {
  ...commaModules,
  "../../comma/agent.ts": () => import("./agent"),
  "../../comma/agentContext.ts": () => import("./agentContext"),
  "../../comma/suggestions.ts": () => import("./suggestions"),
  "../../comma/bridgeState.ts": () => import("./bridgeState"),
  "../../http.ts": () => import("../http"),
};
const SECRET = "agent-secret";
const previous = process.env.COMMA_BRIDGE_SECRET;
beforeEach(() => {
  process.env.COMMA_BRIDGE_SECRET = SECRET;
});
afterEach(() => {
  if (previous === undefined) delete process.env.COMMA_BRIDGE_SECRET;
  else process.env.COMMA_BRIDGE_SECRET = previous;
});

async function setup() {
  const t = convexTest(schema, modules);
  const conversationId = await t.run(async (ctx) => {
    await namePerson(ctx, "+15550001111", "Alex");
    return await ctx.db.insert("comma_conversations", {
      conversationKey: "dm:+15550001111", primaryChatGuid: "iMessage;-;+15550001111", chatGuids: ["iMessage;-;+15550001111"],
      displayName: "+15550001111", isGroup: false, participants: [{ address: "+15550001111", name: null }],
      lastMessageAt: 1, isSpam: false, hasGroupPhoto: false, updatedAt: 1,
    });
  });
  const as = t.withIdentity({ email: ALLOWED_EMAIL });
  const ask = (key: string, text = key, chatId?: Id<"comma_agent_chats">) =>
    as.mutation(api.comma.agent.ask, { conversationId, chatId, key, text, steer: false, model: "claude-opus-5-5", effort: "high" });
  const commands = () => t.run((ctx) => ctx.db.query("comma_agent_commands").collect());
  const items = (chatId: Id<"comma_agent_chats">) => as.query(api.comma.agent.listItems, { chatId });
  return { t, as, conversationId, ask, commands, items };
}

const question = (requestId: string, status: "pending" | "resolved" = "pending"): AgentEntry => ({
  kind: "question", requestId, status, questions: [{ question: "Which?", multiSelect: false, options: [{ label: "A" }, { label: "B" }] }],
});

async function upload(t: Awaited<ReturnType<typeof setup>>["t"], filename: string) {
  const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["bytes"], { type: "image/png" })));
  return (await t.mutation(internal.comma.drafts.recordUpload, { storageId, filename, mimeType: "image/png" })).storageId;
}

describe("client functions", () => {
  test("reject callers who are not Milad", async () => {
    const { t, conversationId } = await setup();
    await expect(t.query(api.comma.agent.chatsFor, { conversationId })).rejects.toThrow("Unauthorized");
    await expect(t.mutation(api.comma.agent.ask, { conversationId, key: "k", text: "hi", steer: false, model: "claude-opus-5-5", effort: "high" }))
      .rejects.toThrow("Unauthorized");
  });

  test("ask without a chat starts one, and its key is idempotent across every chat", async () => {
    const { t, as, conversationId, ask, commands, items } = await setup();
    const chatId = await ask("k1", "draft a reply");
    const other = await ask("k2", "something else");
    expect(other).not.toBe(chatId);
    expect(await ask("k1", "draft a reply")).toBe(chatId);
    expect(await ask("k1", "draft a reply", other)).toBe(chatId);
    expect(await t.run((ctx) => ctx.db.get(chatId))).toMatchObject({ state: "pending", model: "claude-opus-5-5", effort: "high" });
    expect((await as.query(api.comma.agent.chatsFor, { conversationId })).map(({ _id }) => _id).sort()).toEqual([chatId, other].sort());
    expect((await items(chatId)).map(({ key, ordinal, entry }) => [key, ordinal, entry])).toEqual([
      ["k1", 1, { kind: "user", text: "draft a reply", steer: false }],
    ]);
    expect((await commands()).map(({ chatId: id, command, status }) => [id, command, status])).toEqual([
      [chatId, { kind: "message", text: "draft a reply", steer: false, model: "claude-opus-5-5", effort: "high" }, "pending"],
      [other, { kind: "message", text: "something else", steer: false, model: "claude-opus-5-5", effort: "high" }, "pending"],
    ]);
  });

  test("ask in a settled chat reopens it, and refuses a chat from another conversation", async () => {
    const { t, as, ask, items } = await setup();
    const chatId = await ask("k1");
    await t.mutation(internal.comma.agent.agentChat, { chatId, state: "idle" });
    await as.mutation(api.comma.agent.settle, { chatId });
    expect(await ask("k2", "one more thing", chatId)).toBe(chatId);
    const row = await t.run((ctx) => ctx.db.get(chatId));
    expect(row).toMatchObject({ state: "pending" });
    expect(row).not.toHaveProperty("settledAt");
    expect(row).not.toHaveProperty("settledWithConversation");
    expect((await items(chatId)).map(({ key }) => key)).toEqual(["k1", "k2"]);

    const other = await t.run((ctx) => ctx.db.insert("comma_conversations", {
      conversationKey: "dm:other", primaryChatGuid: "x", chatGuids: ["x"], displayName: "Other", isGroup: false, participants: [],
      lastMessageAt: 1, isSpam: false, hasGroupPhoto: false, updatedAt: 1,
    }));
    await expect(as.mutation(api.comma.agent.ask, { conversationId: other, chatId, key: "k3", text: "hi", steer: false, model: "claude-opus-5-5", effort: "high" }))
      .rejects.toThrow("another conversation");
  });

  test("a later ask carries its own selection, moves the chat's to it, and keeps a busy state", async () => {
    const { t, as, conversationId, ask, commands, items } = await setup();
    const chatId = await ask("k1");
    await t.mutation(internal.comma.agent.agentChat, { chatId, state: "running" });
    await as.mutation(api.comma.agent.ask, { conversationId, chatId, key: "k2", text: "faster", steer: true, model: "gpt-6-luna", effort: "low" });
    expect(await t.run((ctx) => ctx.db.get(chatId))).toMatchObject({ state: "running", model: "gpt-6-luna", effort: "low" });
    expect((await commands()).map(({ command }) => command)).toMatchObject([
      { text: "k1", model: "claude-opus-5-5", effort: "high" }, { text: "faster", model: "gpt-6-luna", effort: "low" },
    ]);
    expect((await items(chatId)).map(({ ordinal, entry }) => [ordinal, entry])).toEqual([
      [1, { kind: "user", text: "k1", steer: false }], [2, { kind: "user", text: "faster", steer: true }],
    ]);
    await t.mutation(internal.comma.agent.agentChat, { chatId, state: "idle" });
    await ask("k3", "k3", chatId);
    expect(await t.run((ctx) => ctx.db.get(chatId))).toMatchObject({ state: "pending" });
  });

  test("agentRequestSend trims stray surrounding whitespace so approval does not fail outbound verification", async () => {
    const { t, conversationId, ask, items } = await setup();
    const chatId = await ask("k-trim");
    await t.mutation(internal.comma.agent.agentRequestSend, { chatId, conversationId, itemKey: "sr-1", text: "On my way\n" });
    expect((await items(chatId)).find(({ key }) => key === "sr-1")?.entry).toMatchObject({ kind: "send_request", text: "On my way" });
  });

  test("ask takes recorded uploads, shows their metadata, and refuses one that was never recorded", async () => {
    const { t, as, conversationId, commands, items } = await setup();
    const storageId = await upload(t, "menu.png");
    const chatId = await as.mutation(api.comma.agent.ask, {
      conversationId, key: "k1", text: "what is this", steer: false, model: "claude-opus-5-5", effort: "high",
      attachments: [{ storageId, filename: "renamed.exe", mimeType: "application/x-msdownload", size: 1 }],
    });
    expect((await items(chatId))[0].entry).toEqual({
      kind: "user", text: "what is this", steer: false, attachments: [{ filename: "menu.png", mimeType: "image/png", size: 5 }],
    });
    expect((await commands())[0].command).toMatchObject({ attachments: [{ storageId, filename: "menu.png", mimeType: "image/png", size: 5 }] });
    const stray = await t.run((ctx) => ctx.storage.store(new Blob(["x"])));
    await expect(as.mutation(api.comma.agent.ask, {
      conversationId, key: "k2", text: "and this", steer: false, model: "claude-opus-5-5", effort: "high",
      attachments: [{ storageId: stray, filename: "x", mimeType: "text/plain", size: 1 }],
    })).rejects.toThrow("was not stored");
  });

  test("listItems returns the newest 400 in ascending order", async () => {
    const { t, ask, items } = await setup();
    const chatId = await ask("k0");
    await t.mutation(internal.comma.agent.agentItems, {
      chatId, items: Array.from({ length: 401 }, (_, i) => ({ key: `a${i}`, entry: { kind: "assistant" as const, text: `${i}`, streaming: false } })),
    });
    const listed = await items(chatId);
    expect(listed).toHaveLength(400);
    expect([listed[0].ordinal, listed[399].ordinal]).toEqual([3, 402]);
  });

  test("answer resolves the pending question once and queues one answer command", async () => {
    const { t, as, ask, commands, items } = await setup();
    const chatId = await ask("k1");
    await t.mutation(internal.comma.agent.agentItems, { chatId, items: [{ key: "q", entry: question("r1") }] });
    await as.mutation(api.comma.agent.answer, { chatId, requestId: "r1", answers: { "Which?": "A" } });
    await as.mutation(api.comma.agent.answer, { chatId, requestId: "r1", answers: { "Which?": "B" } });
    expect((await items(chatId)).slice(-1)[0]?.entry).toMatchObject({ kind: "question", status: "resolved", answers: { "Which?": "A" } });
    expect((await commands()).map(({ command }) => command.kind)).toEqual(["message", "answer"]);
  });

  test("stop queues a stop command", async () => {
    const { as, ask, commands } = await setup();
    const chatId = await ask("k1");
    await as.mutation(api.comma.agent.stop, { chatId });
    expect((await commands()).map(({ chatId: id, command }) => [id, command])).toEqual([
      [chatId, { kind: "message", text: "k1", steer: false, model: "claude-opus-5-5", effort: "high" }], [chatId, { kind: "stop" }],
    ]);
  });
});

describe("chat lists, settle, reopen and seen", () => {
  const chatRow = (t: Awaited<ReturnType<typeof setup>>["t"], chatId: Id<"comma_agent_chats">) => t.run((ctx) => ctx.db.get(chatId));

  test("listAgentChats lists only unsettled chats, most recent activity first, titled by the runner or the first ask", async () => {
    const { t, as, ask } = await setup();
    const settled = await ask("k1", "settle me");
    await as.mutation(api.comma.agent.settle, { chatId: settled });
    const older = await ask("k2", "Find Rebecca's email in   the thread");
    await t.mutation(internal.comma.agent.agentChat, { chatId: older, state: "running" });
    await as.mutation(api.comma.agent.settle, { chatId: older });
    const newer = await ask("k3", "Draft a yes");
    await t.mutation(internal.comma.agent.agentChat, { chatId: newer, title: "Friday confirmation" });
    await as.mutation(api.comma.agent.reopen, { chatId: older });
    const listed = await as.query(api.comma.agent.listAgentChats, {});
    expect(listed.map(({ _id, title, state }) => [_id, title, state])).toEqual([
      [newer, "Friday confirmation", "pending"], [older, "Find Rebecca's email in the thread", "running"],
    ]);
    expect(listed[0]).not.toHaveProperty("settledAt");
  });

  test("chatsFor lists a conversation's open and settled chats with a preview of each", async () => {
    const { t, as, conversationId, ask } = await setup();
    const first = await ask("k1", "which list");
    await t.mutation(internal.comma.agent.agentItems, { chatId: first, items: [{ key: "q", entry: question("r1") }] });
    await t.mutation(internal.comma.agent.agentChat, { chatId: first, state: "waiting_input" });
    await as.mutation(api.comma.agent.settle, { chatId: first });
    const second = await ask("k2", "say hi");
    await t.mutation(internal.comma.agent.agentItems, { chatId: second, items: [
      { key: "a", entry: { kind: "assistant", text: "Said hi.", streaming: false } },
      { key: "end", entry: { kind: "turn_end", outcome: "completed" } },
    ] });
    await t.mutation(internal.comma.agent.agentChat, { chatId: second, state: "idle" });
    const listed = await as.query(api.comma.agent.chatsFor, { conversationId });
    expect(listed.map(({ _id, settledAt, preview }) => [_id, settledAt !== undefined, preview])).toEqual([
      [second, false, { kind: "reply", text: "Said hi." }],
      [first, true, undefined],
    ]);
    expect(listed[0].lastTurnEndedAt).toEqual(expect.any(Number));
  });

  test("settling a waiting chat dismisses its question and stops the turn; it stays settled once stopped", async () => {
    const { t, as, ask, commands, items } = await setup();
    const chatId = await ask("k1");
    await t.mutation(internal.comma.agent.agentItems, { chatId, items: [{ key: "q", entry: question("r1") }, { key: "q0", entry: question("r0", "resolved") }] });
    await t.mutation(internal.comma.agent.agentChat, { chatId, state: "waiting_input", sessionId: "s1" });
    await as.mutation(api.comma.agent.settle, { chatId });
    await as.mutation(api.comma.agent.settle, { chatId });
    expect(await chatRow(t, chatId)).toMatchObject({ settledAt: expect.any(Number), settledWithConversation: false });
    expect((await items(chatId)).map(({ entry }) => entry.kind === "question" ? entry.status : entry.kind)).toEqual(["user", "cancelled", "resolved"]);
    expect((await commands()).map(({ command }) => command.kind)).toEqual(["message", "stop"]);
    await t.mutation(internal.comma.agent.agentChat, { chatId, state: "interrupted" });
    expect(await chatRow(t, chatId)).toMatchObject({ settledAt: expect.any(Number) });
  });

  test("settling closes an idle chat's session, leaves a sessionless one alone, and lets a running turn finish", async () => {
    const { t, as, ask, commands } = await setup();
    const idle = await ask("k1");
    await t.mutation(internal.comma.agent.agentChat, { chatId: idle, state: "idle", sessionId: "s1" });
    await as.mutation(api.comma.agent.settle, { chatId: idle });
    const unstarted = await ask("k2");
    await t.mutation(internal.comma.agent.agentChat, { chatId: unstarted, state: "failed" });
    await as.mutation(api.comma.agent.settle, { chatId: unstarted });
    const running = await ask("k3");
    await t.mutation(internal.comma.agent.agentChat, { chatId: running, state: "running", sessionId: "s3" });
    await as.mutation(api.comma.agent.settle, { chatId: running });
    expect((await commands()).filter(({ command }) => command.kind !== "message").map(({ chatId, command }) => [chatId, command.kind]))
      .toEqual([[idle, "close"]]);
    expect(await chatRow(t, running)).toMatchObject({ state: "running", settledAt: expect.any(Number) });
  });

  test("a title lands without moving the chat's activity; a state change moves it", async () => {
    const { t, ask } = await setup();
    const chatId = await ask("k1");
    const { updatedAt } = (await chatRow(t, chatId))!;
    await new Promise((resolve) => setTimeout(resolve, 2));
    await t.mutation(internal.comma.agent.agentChat, { chatId, title: "Friday confirmation" });
    expect(await chatRow(t, chatId)).toMatchObject({ title: "Friday confirmation", updatedAt });
    await t.mutation(internal.comma.agent.agentChat, { chatId, state: "running" });
    expect((await chatRow(t, chatId))!.updatedAt).toBeGreaterThan(updatedAt);
  });

  test("a settled chat that asks a question reopens itself", async () => {
    const { t, as, ask } = await setup();
    const chatId = await ask("k1");
    await t.mutation(internal.comma.agent.agentChat, { chatId, state: "running" });
    await as.mutation(api.comma.agent.settle, { chatId });
    await t.mutation(internal.comma.agent.agentChat, { chatId, state: "waiting_input" });
    const row = await chatRow(t, chatId);
    expect(row).toMatchObject({ state: "waiting_input" });
    expect(row).not.toHaveProperty("settledAt");
    expect(row).not.toHaveProperty("settledWithConversation");
  });

  test("a turn_end stamps lastTurnEndedAt, including recovery's, and markSeen writes only after a new turn ends", async () => {
    const { t, as, ask } = await setup();
    const chatId = await ask("k1");
    await t.mutation(internal.comma.agent.agentItems, { chatId, items: [{ key: "a", entry: { kind: "assistant", text: "hi", streaming: false } }] });
    expect(await chatRow(t, chatId)).not.toHaveProperty("lastTurnEndedAt");
    await as.mutation(api.comma.agent.markSeen, { chatId });
    expect(await chatRow(t, chatId)).not.toHaveProperty("seenAt");

    await t.mutation(internal.comma.agent.agentItems, { chatId, items: [{ key: "end", entry: { kind: "turn_end", outcome: "completed" } }] });
    const { lastTurnEndedAt } = (await chatRow(t, chatId))!;
    expect(lastTurnEndedAt).toEqual(expect.any(Number));
    await new Promise((resolve) => setTimeout(resolve, 2));
    await as.mutation(api.comma.agent.markSeen, { chatId });
    const { seenAt } = (await chatRow(t, chatId))!;
    expect(seenAt).toBeGreaterThan(lastTurnEndedAt!);
    await as.mutation(api.comma.agent.markSeen, { chatId });
    expect((await chatRow(t, chatId))!.seenAt).toBe(seenAt);

    await t.mutation(internal.comma.agent.agentChat, { chatId, state: "running" });
    await t.mutation(internal.comma.agent.agentRecover, { now: seenAt! + 100 });
    expect((await chatRow(t, chatId))!.lastTurnEndedAt).toBe(seenAt! + 100);
  });

  test("settle, reopen and markSeen reject callers who are not Milad", async () => {
    const { t, ask } = await setup();
    const chatId = await ask("k1");
    for (const fn of [api.comma.agent.settle, api.comma.agent.reopen, api.comma.agent.markSeen]) {
      await expect(t.mutation(fn, { chatId })).rejects.toThrow("Unauthorized");
    }
    await expect(t.query(api.comma.agent.listAgentChats, {})).rejects.toThrow("Unauthorized");
  });
});

describe("drafts", () => {
  test("land in an empty composer with their attachments", async () => {
    const { t, as, conversationId, ask, items } = await setup();
    const chatId = await ask("k1");
    const storageId = await upload(t, "a.png");
    const args = { chatId, conversationId, itemKey: "tool-1", text: "On my way", note: "short", attachments: [storageId] };
    expect(await t.mutation(internal.comma.agent.agentDraft, args)).toEqual({ placed: "composer" });
    expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({
      text: "On my way", source: "agent", note: "short", attachments: [{ storageId, filename: "a.png" }],
    });
    expect((await items(chatId)).slice(-1)[0]?.entry).toMatchObject({ kind: "draft", placed: "composer", used: false });

    await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "On my way!" });
    expect(await t.mutation(internal.comma.agent.agentDraft, args)).toEqual({ placed: "composer" });
    expect((await items(chatId)).slice(-1)[0]?.entry).toMatchObject({ placed: "composer" });
  });

  test("wait in the pane when the user has typed, and useDraft moves them over with attachments", async () => {
    const { t, as, conversationId, ask, items } = await setup();
    const chatId = await ask("k1");
    await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "my own words" });
    const storageId = await upload(t, "a.png");
    const args = { chatId, conversationId, itemKey: "tool-1", text: "Agent words", attachments: [storageId] };
    expect(await t.mutation(internal.comma.agent.agentDraft, args)).toEqual({ placed: "pane" });
    expect(await t.mutation(internal.comma.agent.agentDraft, args)).toEqual({ placed: "pane" });
    expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ text: "my own words", source: "user" });
    const [item] = (await items(chatId)).filter(({ entry }) => entry.kind === "draft");
    expect(item.entry).toMatchObject({ placed: "pane", used: false, attachments: [{ storageId, filename: "a.png", size: 5 }] });

    await as.mutation(api.comma.agent.useDraft, { itemId: item._id });
    expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({
      text: "Agent words", source: "agent", attachments: [{ storageId, filename: "a.png" }],
    });
    expect((await items(chatId)).find(({ _id }) => _id === item._id)?.entry).toMatchObject({ used: true });
  });

  test("useDraft refuses anything but a pane draft", async () => {
    const { t, as, conversationId, ask, items } = await setup();
    const chatId = await ask("k1");
    await t.mutation(internal.comma.agent.agentDraft, { chatId, conversationId, itemKey: "d", text: "hi" });
    for (const item of await items(chatId)) {
      await expect(as.mutation(api.comma.agent.useDraft, { itemId: item._id })).rejects.toThrow("Not a draft");
    }
  });

  test("agentDraft refuses another conversation's chat", async () => {
    const { t, ask } = await setup();
    const chatId = await ask("k1");
    const other = await t.run((ctx) => ctx.db.insert("comma_conversations", {
      conversationKey: "dm:other", primaryChatGuid: "x", chatGuids: ["x"], displayName: "Other", isGroup: false, participants: [],
      lastMessageAt: 1, isSpam: false, hasGroupPhoto: false, updatedAt: 1,
    }));
    await expect(t.mutation(internal.comma.agent.agentDraft, { chatId, conversationId: other, itemKey: "d", text: "hi" }))
      .rejects.toThrow("another conversation");
  });
});

describe("send approval", () => {
  async function requested(key = "send-1", text = "See you at 7") {
    const env = await setup();
    const chatId = await env.ask("k1");
    await env.t.mutation(internal.comma.agent.agentRequestSend, { chatId, conversationId: env.conversationId, itemKey: key, text });
    const item = (await env.items(chatId)).find((row) => row.key === key)!;
    const outbox = () => env.t.run((ctx) => ctx.db.query("comma_outbox").collect());
    const chat = () => env.t.run((ctx) => ctx.db.get(chatId));
    return { ...env, chatId, item, outbox, chat };
  }

  test("a request waits for Milad: nothing reaches the outbox, the chat needs him, and the card names the recipient", async () => {
    const { item, outbox, chat, as, conversationId } = await requested();
    expect(item.entry).toEqual({ kind: "send_request", text: "See you at 7", recipient: "Alex", status: "pending" });
    expect(await outbox()).toEqual([]);
    expect(await chat()).toMatchObject({ awaitingApproval: true });
    expect((await as.query(api.comma.agent.chatsFor, { conversationId }))[0]).toMatchObject({
      awaitingApproval: true,
      preview: { kind: "send", text: "See you at 7" },
    });
    expect((await as.query(api.comma.agent.listAgentChats, {}))[0]).toMatchObject({ awaitingApproval: true });
  });

  test("Reject never sends", async () => {
    const { t, item, outbox, chat, as } = await requested();
    await as.mutation(api.comma.agent.decideSend, { itemId: item._id, approve: false });
    await as.mutation(api.comma.agent.decideSend, { itemId: item._id, approve: true });
    expect(await outbox()).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(item._id)))?.entry).toMatchObject({ status: "rejected", decidedAt: expect.any(Number) });
    expect((await chat())?.awaitingApproval).toBeUndefined();
  });

  test("Approve sends the exact text to the chat's conversation, once, and two chats sharing an itemKey both enqueue", async () => {
    const { t, item, outbox, chat, as, conversationId } = await requested("shared-key", "See you at 7");
    await as.mutation(api.comma.agent.decideSend, { itemId: item._id, approve: true });
    await as.mutation(api.comma.agent.decideSend, { itemId: item._id, approve: true });
    expect(await outbox()).toMatchObject([{ conversationId, payload: { kind: "send", text: "See you at 7" }, status: "pending" }]);
    expect((await t.run((ctx) => ctx.db.get(item._id)))?.entry).toMatchObject({ status: "approved" });
    expect((await chat())?.awaitingApproval).toBeUndefined();

    const chat2 = await as.mutation(api.comma.agent.ask, { conversationId, key: "k2", text: "second", steer: false, model: "claude-opus-5-5", effort: "high" });
    await t.mutation(internal.comma.agent.agentRequestSend, { chatId: chat2, conversationId, itemKey: "shared-key", text: "Second text" });
    const item2 = (await as.query(api.comma.agent.listItems, { chatId: chat2 })).find((row) => row.key === "shared-key")!;
    await as.mutation(api.comma.agent.decideSend, { itemId: item2._id, approve: true });
    expect(await outbox()).toHaveLength(2);
  });

  test("a request the conversation's route cannot send is refused before it reaches Milad", async () => {
    const { t, as } = await setup();
    const email = await t.run(async (ctx) => {
      const accountId = await ctx.db.insert("comma_accounts", {
        platform: "gmail", externalId: "milad@example.test", label: "milad@example.test", selfHandles: ["milad@example.test"], health: "ok", createdAt: 1,
      });
      return await ctx.db.insert("comma_conversations", {
        platform: "gmail", accountId, conversationKey: "gm:t1", kind: "emailThread", gmail: { threadId: "t1", subject: "Doors", inInbox: true, bulk: false },
        displayName: "Doors", isGroup: false, participants: [{ address: "venue@example.test", name: null }],
        lastMessageAt: 1, isSpam: false, hasGroupPhoto: false, updatedAt: 1,
      });
    });
    const chatId = await as.mutation(api.comma.agent.ask, { conversationId: email, key: "k1", text: "k1", steer: false, model: "claude-opus-5-5", effort: "high" });
    await expect(t.mutation(internal.comma.agent.agentRequestSend, { chatId, conversationId: email, itemKey: "send-1", text: "See you at 7" }))
      .rejects.toThrow("An email needs someone to send it to");
    expect((await as.query(api.comma.agent.listItems, { chatId })).filter((row) => row.entry.kind === "send_request")).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(chatId)))?.awaitingApproval).toBeUndefined();
  });

  test("only Milad can decide, and settling the chat rejects what is still waiting", async () => {
    const { t, item, outbox, as, chatId } = await requested();
    await expect(t.mutation(api.comma.agent.decideSend, { itemId: item._id, approve: true })).rejects.toThrow("Unauthorized");
    await as.mutation(api.comma.agent.settle, { chatId });
    await as.mutation(api.comma.agent.decideSend, { itemId: item._id, approve: true });
    expect(await outbox()).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(item._id)))?.entry).toMatchObject({ status: "rejected" });
  });
});

describe("runner functions", () => {
  test("pendingAgentCommands rejects a wrong bridge key and joins each command with its chat", async () => {
    const { t, ask } = await setup();
    await expect(t.query(api.comma.agent.pendingAgentCommands, { bridgeKey: "wrong" })).rejects.toThrow("Unauthorized");
    delete process.env.COMMA_BRIDGE_SECRET;
    await expect(t.query(api.comma.agent.pendingAgentCommands, { bridgeKey: "" })).rejects.toThrow("Unauthorized");
    process.env.COMMA_BRIDGE_SECRET = SECRET;
    const chatId = await ask("k1");
    await ask("k2");
    const pending = await t.query(api.comma.agent.pendingAgentCommands, { bridgeKey: SECRET });
    expect(pending.map(({ command }) => command)).toEqual([
      { kind: "message", text: "k1", steer: false, model: "claude-opus-5-5", effort: "high" },
      { kind: "message", text: "k2", steer: false, model: "claude-opus-5-5", effort: "high" },
    ]);
    expect(pending[0]).toMatchObject({ chatId, chat: { model: "claude-opus-5-5", effort: "high", state: "pending" } });
  });

  test("pendingAgentCommands and agentClaim give each attachment a download URL, and null once it is gone", async () => {
    const { t, as, conversationId } = await setup();
    const kept = await upload(t, "kept.png");
    const gone = await upload(t, "gone.png");
    await as.mutation(api.comma.agent.ask, {
      conversationId, key: "k1", text: "look", steer: false, model: "claude-opus-5-5", effort: "high",
      attachments: [kept, gone].map((storageId) => ({ storageId, filename: "", mimeType: "", size: 0 })),
    });
    await t.run((ctx) => ctx.storage.delete(gone));
    const [pending] = await t.query(api.comma.agent.pendingAgentCommands, { bridgeKey: SECRET });
    expect(pending.command).toEqual({
      kind: "message", text: "look", steer: false, model: "claude-opus-5-5", effort: "high", attachments: [
        { url: await t.run((ctx) => ctx.storage.getUrl(kept)), filename: "kept.png", mimeType: "image/png", size: 5 },
        { url: null, filename: "gone.png", mimeType: "image/png", size: 5 },
      ],
    });
    expect(await t.mutation(internal.comma.agent.agentClaim, { ids: [pending._id] })).toEqual([pending]);
  });

  test("a command row written before per-message selection still reaches the runner as it was", async () => {
    const { t, ask } = await setup();
    const chatId = await ask("k1");
    await t.run((ctx) => ctx.db.insert("comma_agent_commands", {
      chatId, command: { kind: "message", text: "old", steer: false }, status: "pending", createdAt: Date.now() + 1,
    }));
    const pending = await t.query(api.comma.agent.pendingAgentCommands, { bridgeKey: SECRET });
    expect(pending[1].command).toEqual({ kind: "message", text: "old", steer: false });
  });

  test("agentClaim takes pending rows once and never returns a taken row", async () => {
    const { t, ask } = await setup();
    await ask("k1");
    await ask("k2");
    const [first, second] = await t.query(api.comma.agent.pendingAgentCommands, { bridgeKey: SECRET });
    const claimed = await t.mutation(internal.comma.agent.agentClaim, { ids: [first._id] });
    expect(claimed).toEqual([first]);
    expect(await t.mutation(internal.comma.agent.agentClaim, { ids: [first._id, second._id] })).toEqual([second]);
    expect(await t.mutation(internal.comma.agent.agentClaim, { ids: [first._id, second._id] })).toEqual([]);
    expect(await t.query(api.comma.agent.pendingAgentCommands, { bridgeKey: SECRET })).toEqual([]);
  });

  test("agentItems patches existing keys in place and orders new keys after the last", async () => {
    const { t, ask, items } = await setup();
    const chatId = await ask("u");
    await t.mutation(internal.comma.agent.agentItems, { chatId, items: [
      { key: "a", entry: { kind: "assistant", text: "Hel", streaming: true } },
      { key: "tool", entry: { kind: "tool", name: "Read", summary: "Read a.ts", status: "running" } },
    ] });
    await t.mutation(internal.comma.agent.agentItems, { chatId, items: [
      { key: "b", entry: { kind: "assistant", text: "Next", streaming: false } },
      { key: "a", entry: { kind: "assistant", text: "Hello", streaming: false } },
      { key: "end", entry: { kind: "turn_end", outcome: "completed", durationMs: 5 } },
    ] });
    expect((await items(chatId)).map(({ key, ordinal, entry }) => [key, ordinal, "text" in entry ? entry.text : entry.kind])).toEqual([
      ["u", 1, "u"], ["a", 2, "Hello"], ["tool", 3, "tool"], ["b", 4, "Next"], ["end", 5, "turn_end"],
    ]);
  });

  test("agentChat patches only the fields it is given", async () => {
    const { t, ask } = await setup();
    const chatId = await ask("k1");
    await t.mutation(internal.comma.agent.agentChat, { chatId, sessionId: "s1", seenThroughMessageAt: 10 });
    await t.mutation(internal.comma.agent.agentChat, { chatId, state: "running" });
    expect(await t.run((ctx) => ctx.db.get(chatId))).toMatchObject({ sessionId: "s1", seenThroughMessageAt: 10, state: "running" });
  });

  test("agentRecover interrupts open turns, cancels their questions, and is idempotent", async () => {
    const { t, ask, items } = await setup();
    const running = await ask("k1");
    await t.mutation(internal.comma.agent.agentChat, { chatId: running, state: "waiting_input" });
    await t.mutation(internal.comma.agent.agentItems, { chatId: running, items: [{ key: "q1", entry: question("r1") }, { key: "q0", entry: question("r0", "resolved") }] });
    const idle = await ask("k2");
    await t.mutation(internal.comma.agent.agentChat, { chatId: idle, state: "idle" });

    expect(await t.mutation(internal.comma.agent.agentRecover, { now: 50 })).toEqual({ chatIds: [running] });
    expect(await t.mutation(internal.comma.agent.agentRecover, { now: 60 })).toEqual({ chatIds: [] });
    expect(await t.run((ctx) => ctx.db.get(running))).toMatchObject({ state: "interrupted" });
    expect(await t.run((ctx) => ctx.db.get(idle))).toMatchObject({ state: "idle" });
    expect((await items(running)).map(({ key, entry }) => [key, entry.kind === "question" ? entry.status : entry.kind])).toEqual([
      ["k1", "user"], ["q1", "cancelled"], ["q0", "resolved"], ["recover-50", "turn_end"],
    ]);
    expect((await items(idle)).map(({ key }) => key)).toEqual(["k2"]);
  });

  test("agentRecover interrupts a pending chat whose command a dead runner took, and fails its running tool steps", async () => {
    const { t, ask, items } = await setup();
    const stranded = await ask("k1");
    const [taken] = await t.query(api.comma.agent.pendingAgentCommands, { bridgeKey: SECRET });
    await t.mutation(internal.comma.agent.agentClaim, { ids: [taken._id] });
    await t.mutation(internal.comma.agent.agentItems, { chatId: stranded, items: [
      { key: "t1", entry: { kind: "tool", name: "Read", summary: "Read a.ts", status: "running" } },
      { key: "t0", entry: { kind: "tool", name: "Read", summary: "Read b.ts", status: "done" } },
    ] });
    const queued = await ask("k2");

    expect(await t.mutation(internal.comma.agent.agentRecover, { now: 50 })).toEqual({ chatIds: [stranded] });
    expect(await t.run((ctx) => ctx.db.get(stranded))).toMatchObject({ state: "interrupted" });
    expect(await t.run((ctx) => ctx.db.get(queued))).toMatchObject({ state: "pending" });
    expect((await items(stranded)).map(({ key, entry }) => [key, entry.kind === "tool" ? entry.status : entry.kind])).toEqual([
      ["k1", "user"], ["t1", "failed"], ["t0", "done"], ["recover-50", "turn_end"],
    ]);
  });

  test("aiStatus reports the runner's latest heartbeat beside the AI process's capabilities", async () => {
    const { t, as } = await setup();
    await t.run((ctx) => ctx.db.insert("comma_bridge_state", { key: "ai", connected: true, lastSeenAt: 1, capabilities: { executor: "ai" as const, suggestions: true, whisperAvailable: false } }));
    const status = () => as.query(api.comma.suggestions.aiStatus, {});
    expect(await status()).toEqual({ suggestions: true, reactionSuggestions: false, agentHeartbeatAt: null });
    await t.mutation(internal.comma.agent.agentHeartbeat, { now: 1_000 });
    expect((await status()).agentHeartbeatAt).toBe(1_000);
    await t.mutation(internal.comma.agent.agentHeartbeat, { now: 2_000 });
    expect((await status()).agentHeartbeatAt).toBe(2_000);
    expect(await t.run((ctx) => ctx.db.query("comma_bridge_state").collect())).toHaveLength(2);
    expect(await t.run((ctx) => ctx.db.query("comma_bridge_state").withIndex("by_key", (q) => q.eq("key", "ai")).unique())).toMatchObject({ capabilities: { suggestions: true } });
  });

});

describe("POST /comma/ingest/agent*", () => {
  const post = (kind: string, body: unknown, token = SECRET) => ({
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
  });

  test("the runner has no route that sends: a draft waits for Milad", async () => {
    const { t, as, conversationId, ask } = await setup();
    const chatId = await ask("k1");
    const outbox = () => t.run((ctx) => ctx.db.query("comma_outbox").collect());
    expect((await t.fetch("/comma/ingest/agentSend", post("agentSend", { conversationId, clientKey: "c1", text: "hi" }))).status).toBe(404);
    expect((await t.fetch("/comma/ingest/agentDraft", post("agentDraft", { chatId, conversationId, itemKey: "d", text: "See you there" }))).status).toBe(200);
    expect(await outbox(), "a draft waits for Milad").toEqual([]);
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "milad-1", conversationId, payload: { kind: "send", text: "See you there" } });
    expect(await outbox()).toMatchObject([{ payload: { kind: "send", text: "See you there" }, status: "pending" }]);
  });

  test("rejects a wrong bearer token", async () => {
    const { t } = await setup();
    expect((await t.fetch("/comma/ingest/agentRecover", post("agentRecover", { now: 1 }, "wrong"))).status).toBe(401);
  });

  test("routes every agent kind to its function", async () => {
    const { t, conversationId, ask } = await setup();
    const chatId = await ask("k1");
    const [pending] = await t.query(api.comma.agent.pendingAgentCommands, { bridgeKey: SECRET });
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["bytes"], { type: "image/png" })));
    const cases: [string, unknown, unknown][] = [
      ["agentClaim", { ids: [pending._id] }, [pending]],
      ["agentRecover", { now: 1 }, { chatIds: [chatId] }],
      ["agentChat", { chatId, state: "running" }, null],
      ["agentItems", { chatId, items: [{ key: "a", entry: { kind: "thinking", text: "hm", streaming: false } }] }, null],
      ["agentHeartbeat", { now: 1 }, null],
      ["agentRecordUpload", { storageId, filename: "a.png", mimeType: "image/png" }, { storageId, size: 5 }],
      ["agentDraft", { chatId, conversationId, itemKey: "d", text: "hi", attachments: [storageId] }, { placed: "composer" }],
      ["agentRequestSend", { chatId, conversationId, itemKey: "s", text: "hi" }, null],
      ["agentContext", { conversationId, limit: 40 }, { title: "Alex", participants: [{ name: "Alex", handles: ["+15550001111"] }], messages: [] }],
      ["agentSearch", { conversationId, query: "hi" }, []],
      ["agentPeople", { conversationId }, [{ address: "+15550001111", name: "Alex", handles: ["+15550001111"], personId: expect.any(String), tags: [], events: [] }]],
      ["agentPersonContext", { conversationId, limit: 5, maxChars: 1000 }, { name: "Alex", lines: [], more: false }],
      ["agentAttachment", { conversationId, guid: "missing" }, null],
    ];
    for (const [kind, body, result] of cases) {
      const response = await t.fetch(`/comma/ingest/${kind}`, post(kind, body));
      expect({ kind, status: response.status, body: await response.json() }).toEqual({ kind, status: 200, body: { ok: true, result } });
    }
    expect((await t.fetch("/comma/ingest/agentItems", post("agentItems", { chatId, items: [{ key: "x", entry: { kind: "nope" } }] }))).status).toBe(400);
  });
});
