import { afterEach, beforeEach, expect, test } from "bun:test";
import { createApp } from "../../server/app";
import type { Config } from "../../server/config";
import { OverlayDb } from "../../server/db";
import { fixtureConversationId } from "../../shared/fixture-ids";
import type { ChatSummary, BridgeMessage } from "../../shared/types";
import type { CommaOutboxPayload } from "../../../../convex/schema/comma/validators";
import { fixtureMessageWindow, registerConvexFixture } from "./convex";
import { FixtureBlueBubbles } from "./fake-bluebubbles";
import { agentAttention, mostUrgent, type AttentionInput } from "../../shared/agent-attention";
import { AGENT_CHAT_GUIDS, CHAT_GUIDS, FIXTURE_NOW, FixtureIdentity, fixtureSeed } from "./world";

const config: Config = {
  bbUrl: "fixture://bluebubbles", bbPassword: "fixture", hostname: "127.0.0.1", port: 0,
  dbPath: ":memory:", convexSiteUrl: null, appleContactsIngestSecret: null,
  convexCloudUrl: null, identityKey: null, commaBridgeSecret: null,
};
let fixture: Awaited<ReturnType<typeof createApp>>;
let bb: FixtureBlueBubbles;
let db: OverlayDb;
let reset: () => void;
beforeEach(async () => {
  bb = new FixtureBlueBubbles(fixtureSeed());
  db = new OverlayDb(":memory:");
  const identity = new FixtureIdentity();
  fixture = await createApp({
    config, bb, db, now: () => FIXTURE_NOW, names: identity, identity, backgroundServices: false,
    configureFixtureRoutes: (app, controls) => { reset = registerConvexFixture(app, controls, bb, db, identity, {
      "comma/history:messageWindow": (args) => fixtureMessageWindow(bb, identity, args),
    }); },
  });
});
afterEach(() => fixture.dispose());

async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const response = await fixture.app.request("/__fixture/convex", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, args }),
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json() as Promise<T>;
}
const query = <T>(name: string, args?: Record<string, unknown>) => call<T>(`comma/queries:${name}`, args);
const conversation = (guid = CHAT_GUIDS.needs as string) => query<{ _id: string; primaryChatGuid: string; displayName: string; flags: ChatSummary["flags"] }>("resolveChat", { chatGuid: guid });
const messages = (guid = CHAT_GUIDS.needs as string) => query<{ page: Array<BridgeMessage & { attachments: unknown[]; clientKey?: string }> }>("listMessages", { conversationId: fixtureConversationId(guid), paginationOpts: { numItems: 100, cursor: null } });
const command = (payload: CommaOutboxPayload, guid = CHAT_GUIDS.needs as string, clientKey: string = crypto.randomUUID()) => call<string>("comma/outbox:enqueue", { clientKey, conversationId: fixtureConversationId(guid), payload });

test("Convex pagination and resolution use the fixture world", async () => {
  type Page = { page: Array<{ _id: string; primaryChatGuid: string }>; isDone: boolean; continueCursor: string };
  const all = (await query<Page>("listConversations", { paginationOpts: { numItems: 1000, cursor: null } })).page;
  expect(all.map((row) => row.primaryChatGuid)).toContain(CHAT_GUIDS.needs);
  const first = await query<Page>("listConversations", { paginationOpts: { numItems: 2, cursor: null } });
  expect(first.page).toEqual(all.slice(0, 2));
  expect(first.isDone).toBe(false);
  const remainder = await query<typeof first>("listConversations", { paginationOpts: { numItems: 100, cursor: first.continueCursor } });
  expect(remainder.page).toEqual(all.slice(2));
  expect(remainder.isDone).toBe(true);
  expect((await conversation())._id).toBe(fixtureConversationId(CHAT_GUIDS.needs));
  expect(await query("resolveChat", { chatGuid: "missing" })).toBeNull();
  const page = await messages();
  expect(page.page.map((row) => row.guid)).toEqual(["needs-2", "needs-1"]);
  expect(page.page[0]).toMatchObject({ conversationId: fixtureConversationId(CHAT_GUIDS.needs), sourceVersion: 1, mentions: [], isTapback: false });
});

test("sends share BlueBubbles history, preserve the client key, clear drafts, and deduplicate", async () => {
  await call("comma/drafts:setDraft", { conversationId: fixtureConversationId(CHAT_GUIDS.needs), text: "draft" });
  expect(await query("getDraft", { conversationId: fixtureConversationId(CHAT_GUIDS.needs) })).toMatchObject({ text: "draft" });
  const clientKey = "fixture-send-key";
  const receipt = await command({ kind: "send", text: "sent through Convex", replyToGuid: "needs-2" }, CHAT_GUIDS.needs, clientKey);
  expect(await command({ kind: "send", text: "sent through Convex" }, CHAT_GUIDS.needs, clientKey)).toBe(receipt);
  expect(await query("getDraft", { conversationId: fixtureConversationId(CHAT_GUIDS.needs) })).toBeNull();
  const page = await messages();
  expect(page.page[0]).toMatchObject({ text: "sent through Convex", clientKey, replyToGuid: "needs-2", replyToPreview: "Can you send the final arrival time?" });
  expect(page.page.filter((row) => row.clientKey === clientKey)).toHaveLength(1);
  const raw = await bb.chatMessages(CHAT_GUIDS.needs, { limit: 100, sort: "DESC" });
  if (!raw.ok) throw new Error(raw.error);
  expect(raw.value[0]?.guid).toBe(page.page[0].guid);
  expect(await call<unknown>("comma/outbox:outboxStatusFor", { clientKeys: [clientKey] })).toEqual([{ clientKey, status: "sent" }]);
});

test("read, unread, settle, unsettle, pin, and mute enqueued by an older client apply to the triage state", async () => {
  await command({ kind: "markUnread" });
  expect((await conversation()).flags?.unread).toBe(true);
  await command({ kind: "markRead" });
  expect((await conversation()).flags?.unread).toBeUndefined();
  await command({ kind: "settle", messageGuid: "needs-2" });
  expect((await conversation()).flags?.unresponded).toBeUndefined();
  await command({ kind: "unsettle" });
  expect((await conversation()).flags?.unresponded).toBe(true);
  await command({ kind: "pin", value: false });
  expect((await conversation()).flags?.pinned).toBeUndefined();
  const mute = await command({ kind: "mute", value: true });
  expect(await call("comma/outbox:getCommand", { commandId: mute })).toMatchObject({ status: "sent", result: { kind: "mute", ok: true } });
});

test("comma/triage settles against the shown last message, reads with a receipt, and a reply joins the clear log", async () => {
  const triage = (name: string, args: Record<string, unknown> = {}) => call<unknown>(`comma/triage:${name}`, { conversationId: fixtureConversationId(CHAT_GUIDS.needs), ...args });
  await expect(triage("settle", { anchor: "needs-1" })).rejects.toThrow("latest message changed");
  await triage("settle", { anchor: "needs-2" });
  expect((await conversation()).flags?.unresponded).toBeUndefined();
  await triage("unsettle");
  expect((await conversation()).flags?.unresponded).toBe(true);
  await triage("markUnread");
  const receipt = await triage("markRead", { at: FIXTURE_NOW });
  expect((await conversation()).flags?.unread).toBeUndefined();
  expect(await call("comma/outbox:getCommand", { commandId: receipt })).toMatchObject({ status: "sent", result: { kind: "markRead", ok: true } });
  await triage("markUnread");
  bb.setFault("markRead", "offline");
  const failed = await triage("markRead", { at: FIXTURE_NOW });
  bb.setFault(null);
  expect((await conversation()).flags?.unread).toBeUndefined();
  expect(await call("comma/outbox:getCommand", { commandId: failed })).toMatchObject({ status: "failed" });
  await command({ kind: "send", text: "on it" });
  const today = await call<{ cleared: unknown[] }>("comma/today:get", { day: "2026-10-27" });
  expect(today.cleared).toEqual([{ conversationId: fixtureConversationId(CHAT_GUIDS.needs), at: expect.any(Number) }]);
});

test("settle and un-settle carry the conversation's agent chats, and sending a chat's draft settles it", async () => {
  type Summary = { _id: string; settledAt?: number; state: string };
  const ask = (key: string, text: string) => call<string>("comma/agent:ask", { conversationId: fixtureConversationId(CHAT_GUIDS.needs), key, text, steer: false, model: "claude-opus-5-6", effort: "high" });
  const chat = async (chatId: string) => (await call<Summary[]>("comma/agent:chatsFor", { conversationId: fixtureConversationId(CHAT_GUIDS.needs) })).find((row) => row._id === chatId)!;
  const working = await ask("k1", "take your time");
  const own = await ask("k2", "take your time too");
  await call("comma/agent:settle", { chatId: own });
  await command({ kind: "settle" });
  expect((await chat(working)).settledAt).toEqual(expect.any(Number));
  await command({ kind: "unsettle" });
  expect((await chat(working)).settledAt).toBeUndefined();
  expect((await chat(own)).settledAt).toEqual(expect.any(Number));

  const until = async (done: () => Promise<boolean>) => { for (let tries = 0; !(await done()) && tries < 100; tries++) await Bun.sleep(20); };
  const drafted = await ask("k3", "add them to the guest list");
  await until(async () => (await chat(drafted)).state === "waiting_input");
  await call("comma/agent:answer", { chatId: drafted, requestId: "k3-turn-question", answers: { "Which list?": "Freaquency 10/31" } });
  const draft = () => query<{ agentChatId?: string } | null>("getDraft", { conversationId: fixtureConversationId(CHAT_GUIDS.needs) });
  await until(async () => (await draft()) !== null);
  expect((await draft())?.agentChatId).toBe(drafted);
  await call("comma/drafts:setDraft", { conversationId: fixtureConversationId(CHAT_GUIDS.needs), text: "See you there" });
  await command({ kind: "send", text: "See you there" });
  expect((await chat(drafted)).settledAt).toEqual(expect.any(Number));
  expect((await chat(working)).settledAt).toBeUndefined();
});

test("a conversation's agent chats settle and reopen without a bridge command", async () => {
  type Summary = { settledAt?: number };
  const open = async () => (await call<Summary[]>("comma/agent:chatsFor", { conversationId: fixtureConversationId(AGENT_CHAT_GUIDS.several) })).map((chat) => chat.settledAt === undefined);
  expect(await open()).toEqual([true, true, false, false]);
  await call("comma/agent:settleConversationAgents", { conversationId: fixtureConversationId(AGENT_CHAT_GUIDS.several) });
  expect(await open()).toEqual([false, false, false, false]);
  await call("comma/agent:reopenConversationAgents", { conversationId: fixtureConversationId(AGENT_CHAT_GUIDS.several) });
  expect(await open()).toEqual([true, true, false, false]);

  await command({ kind: "settle" }, AGENT_CHAT_GUIDS.several);
  await command({ kind: "settle" }, AGENT_CHAT_GUIDS.several);
  await command({ kind: "unsettle" }, AGENT_CHAT_GUIDS.several);
  expect(await open(), "undoing a settle that closed nothing reopens nothing").toEqual([false, false, false, false]);
});

test("the seeded agent chats cover every attention, come back on reset, and Leah has two open and two settled", async () => {
  type Summary = AttentionInput & { _id: string; conversationId: string; title: string; preview?: { kind: string } };
  const attentions = async () => {
    const open = await call<Summary[]>("comma/agent:listAgentChats");
    const people = Object.entries(AGENT_CHAT_GUIDS).map(([name, guid]) => {
      const top = mostUrgent(open.filter((chat) => chat.conversationId === fixtureConversationId(guid)));
      return [name, top ? agentAttention(top) : "none"];
    });
    return { count: open.length, people: Object.fromEntries(people) };
  };
  const seeded = { count: 7, people: { needsYou: "needs_you", ready: "ready", working: "working", failed: "failed", open: "open", several: "ready" } };
  expect(await attentions()).toEqual(seeded);
  const leah = await call<Summary[]>("comma/agent:chatsFor", { conversationId: fixtureConversationId(AGENT_CHAT_GUIDS.several) });
  expect(leah.map((chat) => [chat.title, chat.settledAt !== undefined, agentAttention(chat)])).toEqual([
    ["Rideshare codes", false, "ready"], ["Hotel block for the crew", false, "open"],
    ["Flyer feedback", true, "settled"], ["Leah's birthday dinner", true, "settled"],
  ]);
  const ready = await call<Summary[]>("comma/agent:chatsFor", { conversationId: fixtureConversationId(AGENT_CHAT_GUIDS.ready) });
  expect(ready[0]?.preview).toEqual({ kind: "draft", text: "You're on the list for Friday, see you there" });

  await command({ kind: "settle" }, AGENT_CHAT_GUIDS.needsYou);
  expect(await attentions()).toEqual({ count: 6, people: { ...seeded.people, needsYou: "none" } });
  reset();
  expect(await attentions()).toEqual(seeded);
});

test("concurrent enqueue retries execute a send once and failed execution can retry", async () => {
  const payload = { kind: "send", text: "concurrent send" } as const;
  bb.setFault("sendText", "offline");
  await expect(command(payload, CHAT_GUIDS.needs, "concurrent-key")).rejects.toThrow("offline");
  bb.setFault(null);
  bb.setSendTiming({ delayMs: 30, echo: false });
  const receipts = await Promise.all([
    command(payload, CHAT_GUIDS.needs, "concurrent-key"),
    command(payload, CHAT_GUIDS.needs, "concurrent-key"),
  ]);
  expect(receipts[0]).toBe(receipts[1]);
  expect((await messages()).page.filter((row) => row.clientKey === "concurrent-key")).toHaveLength(1);
});

test("reactions, edits, unsends, deletes, and rename persist in the fixture world", async () => {
  await command({ kind: "react", messageGuid: "needs-2", reaction: "like", remove: false });
  expect((await messages()).page.find((row) => row.guid === "needs-2")?.reactions).toMatchObject([{ key: "like", isFromMe: true }]);
  await command({ kind: "react", messageGuid: "needs-2", reaction: "like", remove: true });
  expect((await messages()).page.find((row) => row.guid === "needs-2")?.reactions).toEqual([]);
  await command({ kind: "edit", messageGuid: "needs-1", text: "edited fixture" });
  expect((await messages()).page.find((row) => row.guid === "needs-1")).toMatchObject({ text: "edited fixture", edited: true });
  await command({ kind: "unsend", messageGuid: "needs-1" });
  expect((await messages()).page.map((row) => row.guid)).toEqual(["needs-2"]);
  await command({ kind: "delete", messageGuid: "needs-2" });
  expect((await messages()).page).toEqual([]);
  await command({ kind: "rename", name: "Renamed Crew" }, CHAT_GUIDS.unreadGroup);
  expect((await conversation(CHAT_GUIDS.unreadGroup)).displayName).toBe("Renamed Crew");
});

test("scheduled commands and BlueBubbles changes appear in the Convex scheduled query", async () => {
  const sendAt = Date.now() + 86_400_000;
  await command({ kind: "schedule", text: "scheduled Convex", sendAt });
  const rows = await query<Array<{ bbId: number; text: string }>>("listScheduled");
  const scheduled = rows.find((row) => row.text === "scheduled Convex")!;
  expect(scheduled).toBeDefined();
  await command({ kind: "editScheduled", bbId: scheduled.bbId, text: "edited schedule", sendAt: sendAt + 1 });
  expect(await query("listScheduled")).toContainEqual(expect.objectContaining({ bbId: scheduled.bbId, text: "edited schedule" }));
  await command({ kind: "cancelScheduled", bbId: scheduled.bbId });
  expect((await query<typeof rows>("listScheduled")).some((row) => row.bbId === scheduled.bbId)).toBe(false);
});

test("send faults fail the Convex call and echo timing preserves a shared identity", async () => {
  bb.setFault("sendText", "offline");
  await expect(command({ kind: "send", text: "failed" })).rejects.toThrow("offline");
  expect((await messages()).page.some((row) => row.text === "failed")).toBe(false);
  bb.setFault(null);
  bb.setSendTiming({ delayMs: 30, echo: true });
  let resolveEcho!: () => void;
  const echo = new Promise<void>((resolve) => { resolveEcho = resolve; });
  const unsubscribe = bb.onEvent((event) => { if (event.kind === "new-message") resolveEcho(); });
  let done = false;
  const pending = command({ kind: "send", text: "early echo" }, CHAT_GUIDS.needs, "early-key").then(() => { done = true; });
  await echo;
  expect(done).toBe(false);
  expect((await messages()).page[0]).toMatchObject({ text: "early echo", clientKey: "early-key" });
  await pending;
  unsubscribe();
});

test("unknown function names return a diagnostic 400 and reset clears fixture drafts", async () => {
  const response = await fixture.app.request("/__fixture/convex", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "comma/queries:missing", args: {} }) });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "Unknown fixture Convex function: comma/queries:missing" });
  await call("comma/drafts:setDraft", { conversationId: fixtureConversationId(CHAT_GUIDS.needs), text: "draft" });
  reset();
  expect(await query("getDraft", { conversationId: fixtureConversationId(CHAT_GUIDS.needs) })).toBeNull();
});

test("link preview actions return deterministic public previews and null for blocked URLs", async () => {
  const name = "comma/linkPreview:fetchLinkPreview";
  const url = "https://example.com/article";
  const preview = await call(name, { url });
  expect(preview).toEqual({
    url, title: "Fixture link preview", description: "A deterministic preview for fixture messages.",
    image: null, siteName: "example.com",
  });
  expect(await call(name, { url })).toEqual(preview);
  for (const blocked of ["http://localhost/", "http://10.0.0.1/", "https://device.ts.net/", "not a URL"]) {
    expect(await call(name, { url: blocked })).toBeNull();
  }
});

const history = (bounds: { before?: number; after?: number; around?: number }) => call<Array<BridgeMessage & { attachments: unknown[] }>>(
  "comma/history:messageWindow", { conversationId: fixtureConversationId(CHAT_GUIDS.needs), ...bounds },
);

test("history fixture serves strict windows, joins reactions and stays live", async () => {
  const rows = (await messages()).page.toReversed();
  expect((await history({ around: rows[0].dateCreated })).map((row) => row.guid)).toEqual(["needs-1", "needs-2"]);
  expect((await history({ before: rows[1].dateCreated })).map((row) => row.guid)).toEqual(["needs-1"]);
  expect((await history({ after: rows[0].dateCreated })).map((row) => row.guid)).toEqual(["needs-2"]);
  expect(await history({ before: rows[0].dateCreated })).toEqual([]);
  await command({ kind: "react", messageGuid: "needs-2", reaction: "love", remove: false });
  expect((await history({ around: rows[0].dateCreated }))[1].reactions).toMatchObject([{ key: "love", isFromMe: true }]);
  bb.receiveMessage(CHAT_GUIDS.needs, "live history");
  expect((await history({ around: rows[0].dateCreated })).at(-1)?.text).toBe("live history");
  await expect(history({})).rejects.toThrow("Exactly one");
  await expect(history({ before: 0, around: 0 })).rejects.toThrow("Exactly one");
});

test("fixture contact search, normalized DM lookup and raw chat info use the fixture world", async () => {
  const contacts = await call<Array<{ address: string; name: string; is_favorite?: boolean }>>("identity/queries:searchContacts", { key: "fixture-only", q: "alex" });
  expect(contacts).toEqual([{ address: "+16195550101", name: "Alex Rivera", is_favorite: true }]);
  expect(await call("identity/queries:searchContacts", { key: "fixture-only", q: "(619) 555-0101" })).toEqual(contacts);
  expect(await call("comma/conversationInfo:findChat", { address: "(619) 555-0101" })).toMatchObject({
    chatGuid: CHAT_GUIDS.needs, service: "iMessage", isGroup: false, participants: ["+16195550101"],
  });
  expect(await call("comma/conversationInfo:findChat", { address: "+16195550101", service: "SMS" })).toBeNull();
  expect(await call("comma/conversationInfo:chatInfo", { conversationId: fixtureConversationId(CHAT_GUIDS.needs) })).toMatchObject({
    displayName: null, participants: [{ address: "+16195550101", name: "Alex Rivera", is_favorite: true }],
  });
  await bb.renameGroup(CHAT_GUIDS.unreadGroup, "");
  expect(await call("comma/conversationInfo:chatInfo", { conversationId: fixtureConversationId(CHAT_GUIDS.unreadGroup) })).toMatchObject({ displayName: null, isGroup: true });
  expect(await call("comma/conversationInfo:chatInfo", { conversationId: fixtureConversationId("missing") })).toBeNull();
  expect(await call("comma/conversationInfo:findChat", { address: "missing@example.com" })).toBeNull();
  const capped = await call<unknown[]>("identity/queries:searchContacts", { key: "fixture-only", q: "contact", limit: 100 });
  expect(capped.length).toBeLessThanOrEqual(25);
});

test("presence and bridge capabilities queries support the typing command fixture", async () => {
  const imessage = await call<{ key: string; lastSeenAt: number }>("comma/bridgeState:routeExecutorStatus", { platform: "imessage", accountId: null });
  expect(imessage).toMatchObject({ key: "imessage:fixture", capabilities: { executor: "imessage", privateApi: true } });
  expect(imessage.lastSeenAt).toBeGreaterThan(0);
  expect(await call("comma/presence:presence", { conversationId: fixtureConversationId(CHAT_GUIDS.needs) })).toBeNull();
  const receipt = await command({ kind: "typing", active: true, expiresAt: Date.now() + 1000 });
  expect(await call("comma/outbox:getCommand", { commandId: receipt })).toMatchObject({ status: "sent", result: { kind: "typing", ok: true } });
  await command({ kind: "typing", active: false, expiresAt: Date.now() });
  await command({ kind: "typing", active: true, expiresAt: Date.now() - 1 });
});

test("Convex media fixture serves gallery objects, storage URLs, upload finalization, and command results", async () => {
  const gallery = await call<Array<{ guid: string; originalUrl: string | null; thumbUrl: string | null }>>("comma/media:gallery", { conversationId: fixtureConversationId(CHAT_GUIDS.unreadGroup) });
  expect(gallery).toHaveLength(1);
  expect(gallery[0]).toMatchObject({ guid: "fixture-image", originalUrl: "/__fixture/media/fixture-image", thumbUrl: "/__fixture/media/fixture-image" });
  expect(await call("comma/media:attachmentMedia", { guid: "fixture-image" })).toMatchObject({ guid: "fixture-image", originalUrl: gallery[0]!.originalUrl, thumbUrl: gallery[0]!.thumbUrl });
  expect(await call("comma/media:attachmentMedia", { guid: "missing" })).toBeNull();
  expect(await call("comma/media:attachmentChatGuid", { guid: "fixture-image" })).toBe(CHAT_GUIDS.unreadGroup);
  const url = await call<string>("comma/uploads:generateAttachmentUploadUrl");
  const uploaded = await fixture.app.request(url, { method: "POST", headers: { "Content-Type": "audio/mp4" }, body: "voice" });
  const { storageId } = await uploaded.json() as { storageId: string };
  await expect(command({ kind: "sendAttachment", storageId: storageId as Extract<CommaOutboxPayload, { kind: "sendAttachment" }>["storageId"], filename: "memo.m4a", mimeType: "audio/mp4", isAudioMessage: true })).rejects.toThrow("Finalized");
  await call("comma/uploads:finalizeUpload", { storageId, filename: "memo.m4a", mimeType: "audio/mp4" });
  const commandId = await command({ kind: "sendAttachment", storageId: storageId as Extract<CommaOutboxPayload, { kind: "sendAttachment" }>["storageId"], filename: "memo.m4a", mimeType: "audio/mp4", caption: "listen", isAudioMessage: true });
  expect(await call("comma/outbox:getCommand", { commandId })).toMatchObject({ status: "sent", result: { kind: "sendAttachment", message: { attachments: [{ guid: storageId, mimeType: "audio/mp4" }] } } });
  expect((await messages()).page.some((m) => m.attachments.some((a) => (a as { guid: string }).guid === storageId))).toBe(true);
  expect(await (await fixture.app.request(`/__fixture/media/${storageId}`)).text()).toBe("voice");
  const transcriptId = await command({ kind: "transcribe", attachmentGuid: storageId });
  expect(await call("comma/outbox:getCommand", { commandId: transcriptId })).toMatchObject({ result: { kind: "transcribe", transcript: { state: "unavailable" } } });
  expect(await call("comma/media:transcriptState", { attachmentGuid: storageId })).toMatchObject({ state: "unavailable" });
});

test("peer presence survives fixture resets and follows on/off bridge events", async () => {
  for (let index = 0; index < 2; index++) {
    reset();
    bb.receiveTyping(CHAT_GUIDS.needs, true);
    const presence = await call<{ peerTyping: boolean; expiresAt: number }>("comma/presence:presence", { conversationId: fixtureConversationId(CHAT_GUIDS.needs) });
    expect(presence.peerTyping).toBe(true);
    expect(presence.expiresAt).toBeGreaterThan(new Date().getTime());
    bb.receiveTyping(CHAT_GUIDS.needs, false);
    expect(await call("comma/presence:presence", { conversationId: fixtureConversationId(CHAT_GUIDS.needs) })).toMatchObject({ peerTyping: false });
  }
});

test("text attachments tolerate Bun's charset MIME parameter and remain visible in Convex", async () => {
  const url = await call<string>("comma/uploads:generateAttachmentUploadUrl");
  const response = await fixture.app.request(url, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "notes" });
  const { storageId } = await response.json() as { storageId: string };
  await call("comma/uploads:finalizeUpload", { storageId, filename: "notes.txt", mimeType: "text/plain" });
  await command({ kind: "sendAttachment", storageId: storageId as Extract<CommaOutboxPayload, { kind: "sendAttachment" }>["storageId"],
    filename: "notes.txt", mimeType: "text/plain", caption: "Here are the notes", isAudioMessage: false });
  expect((await messages()).page).toContainEqual(expect.objectContaining({ text: "Here are the notes",
    attachments: [expect.objectContaining({ guid: storageId, mimeType: "text/plain", filename: "notes.txt" })] }));
});

test("a fixture identity rename renames the conversation, its senders and its search names on the next read", async () => {
  const before = await query<{ displayName: string; known?: false; searchNames?: string[] }>("resolveChat", { chatGuid: CHAT_GUIDS.needs });
  expect(before.displayName).toBe("Alex Rivera");
  expect(before.known).toBeUndefined();
  expect(before.searchNames).toBeUndefined();
  await call("identity/mutations:renamePerson", { personId: "fixture-alex", display_name: "Lex Rivera", nickname: "Lex" });
  const renamed = await query<{ displayName: string; known?: false; participants: Array<{ address: string; name?: string }>; lastMessage?: { senderName?: string }; searchNames?: string[] }>("resolveChat", { chatGuid: CHAT_GUIDS.needs });
  expect(renamed).toMatchObject({
    displayName: "Lex Rivera", searchNames: ["lex"],
  });
  expect(renamed.participants[0]?.name).toBeUndefined();
  expect(renamed.lastMessage?.senderName).toBeUndefined();
  expect(renamed.known).toBeUndefined();
  expect((await messages()).page.find((m) => !m.isFromMe)?.sender?.name).toBe("Lex Rivera");
  const unknown = await query<{ known?: false; participants: Array<{ name?: string }> }>("resolveChat", { chatGuid: CHAT_GUIDS.unknown });
  expect(unknown.known).toBe(false);
  expect(unknown.participants[0]?.name).toBeUndefined();
  reset();
  expect(await query("resolveChat", { chatGuid: CHAT_GUIDS.needs })).toMatchObject({ displayName: "Alex Rivera" });
});

test("fixture talk items support person-only upserts, listOpenPeople grouping, and markDone", async () => {
  await call("comma/talkItems:upsert", {
    personId: "person-erin",
    displayName: "Erin Williams",
    phone: "+15550109999",
    email: "erin@example.com",
    bot: "finance",
    itemId: "w9",
    why: "Confirm W-9 and payout method",
    points: ["Collect signed W-9", "Confirm ACH vs Zelle"],
    due: "2026-08-22",
  });
  await call("comma/talkItems:upsert", {
    personId: "person-erin",
    displayName: "Erin Williams",
    bot: "ops",
    itemId: "arrival",
    why: "Share load-in details",
    due: "2026-09-01",
  });
  await call("comma/talkItems:upsert", {
    chatGuid: CHAT_GUIDS.needs,
    bot: "ops",
    itemId: "alex-follow",
    why: "Confirm doors",
  });

  const openChats = await call<Array<{ conversationId: string }>>("comma/talkItems:listOpen");
  expect(openChats).toHaveLength(1);
  expect(openChats[0]?.conversationId).toBe(fixtureConversationId(CHAT_GUIDS.needs));

  const people = await call<Array<{
    personId: string;
    displayName: string;
    phone?: string;
    email?: string;
    count: number;
    due?: string;
    why: string;
    bots: string[];
    items: Array<{ _id: string; bot: string; itemId: string; why: string; points?: string[]; due?: string }>;
  }>>("comma/talkItems:listOpenPeople");
  expect(people).toHaveLength(1);
  expect(people[0]).toMatchObject({
    personId: "person-erin",
    displayName: "Erin Williams",
    phone: "+15550109999",
    email: "erin@example.com",
    count: 2,
    due: "2026-08-22",
    why: "Confirm W-9 and payout method",
    bots: ["finance", "ops"],
  });
  expect(people[0]!.items.map((item) => item.itemId)).toEqual(["w9", "arrival"]);

  await call("comma/talkItems:markDone", { ids: [people[0]!.items[0]!._id] });
  const afterOne = await call<typeof people>("comma/talkItems:listOpenPeople");
  expect(afterOne).toHaveLength(1);
  expect(afterOne[0]).toMatchObject({ count: 1, why: "Share load-in details", due: "2026-09-01" });

  await call("comma/talkItems:markDone", { ids: [afterOne[0]!.items[0]!._id] });
  expect(await call("comma/talkItems:listOpenPeople")).toEqual([]);
});

test("routeExecutorStatus resolves top-level slack and gmail platforms", async () => {
  expect(await call("comma/bridgeState:routeExecutorStatus", { platform: "slack", accountId: null })).toMatchObject({
    key: "slack:account-slack", connected: true, capabilities: { executor: "slack" },
  });
  expect(await call("comma/bridgeState:routeExecutorStatus", { platform: "gmail", accountId: null })).toMatchObject({
    key: "gmail:account-gmail", connected: true, capabilities: { executor: "gmail" },
  });
});

test("fixture reset drops in-flight sends so they cannot leak into the next test", async () => {
  await fixture.app.request("/__fixture/latency", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "outbox:send", delayMs: 40 }),
  });
  const pending = command({ kind: "send", text: "stale across reset" }, CHAT_GUIDS.needs, "stale-reset-key");
  await Bun.sleep(10);
  reset();
  await pending;
  expect((await messages()).page.some((row) => row.text === "stale across reset")).toBe(false);
  expect(await call("comma/outbox:outboxStatusFor", { clientKeys: ["stale-reset-key"] })).toEqual([]);
});

test("a held offline send that fails on reconnect keeps its temp message as failed", async () => {
  await fixture.app.request("/__fixture/mini", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ online: false, notSentAfterMs: 60_000 }),
  });
  await command({ kind: "send", text: "held then fails" }, CHAT_GUIDS.needs, "held-fail-key");
  expect((await messages()).page.find((row) => row.clientKey === "held-fail-key")).toMatchObject({ sendState: "queued" });
  bb.setFault("sendText", "offline");
  await fixture.app.request("/__fixture/mini", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ online: true }),
  });
  let status: Array<{ clientKey: string; status: string; error?: string }> = [];
  for (let tries = 0; tries < 50; tries++) {
    status = await call<typeof status>("comma/outbox:outboxStatusFor", { clientKeys: ["held-fail-key"] });
    if (status[0]?.status === "failed") break;
    await Bun.sleep(10);
  }
  bb.setFault(null);
  expect(status).toEqual([{ clientKey: "held-fail-key", status: "failed", error: "offline" }]);
  expect((await messages()).page.find((row) => row.clientKey === "held-fail-key")).toMatchObject({ sendState: "failed", error: 1 });
});
