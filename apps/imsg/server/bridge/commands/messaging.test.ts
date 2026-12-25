import { expect, spyOn, test } from "bun:test";
import type { BBMessage } from "../../bb-types";
import { FakeBlueBubbles } from "../../bluebubbles-fake";
import { ChatCommands, UnknownSendError } from "../../commands";
import { ContactBook } from "../../contacts";
import { OverlayDb } from "../../db";
import { FakeIngest } from "../fake-ingest";
import { MessageWriter } from "../live";
import { ReconcileBridge } from "../reconcile";
import { messagingHandlers } from "./messaging";
import type { IMessageContext } from "./types";

const CHAT = "iMessage;-;+15550001111";
const GROUP = "iMessage;+;group";
function harness(chatGuid = CHAT, privateApi = true, emojiReactions = false) {
  const raw: BBMessage = { guid: "inbound", originalROWID: 1, text: "hi", isFromMe: false, dateCreated: 100,
    handle: { address: "+15550001111" }, chats: [{ guid: chatGuid }] };
  const bb = new FakeBlueBubbles({ privateApi, emojiReactions, chats: [{ guid: chatGuid,
    participants: [{ address: "+15550001111" }], messages: [raw] }] });
  const send = bb.sendText.bind(bb);
  let rowid = 1;
  bb.sendText = async (...args) => {
    const result = await send(...args);
    if (result.ok) result.value.originalROWID = ++rowid;
    return result;
  };
  const db = new OverlayDb(":memory:");
  const names = new ContactBook(bb);
  const commands = new ChatCommands(bb, names);
  const ingest = new FakeIngest();
  const writer = new MessageWriter({ bb, db, ingest });
  const context: IMessageContext = { chatGuid, commands, writer, signal: new AbortController().signal,
    row: { clientKey: "key" } as IMessageContext["row"], withLeaseRenewal: (work) => work() };
  return { bb, db, commands, ingest, writer, context, raw };
}

test("send passes mentions, reply part and the client key and returns the full message", async () => {
  const h = harness();
  const send = spyOn(h.bb, "sendText");
  const result = await messagingHandlers.send.execute(h.context, { kind: "send", text: "Hi Alex", replyToGuid: "inbound",
    replyToPart: 2, mentions: [{ start: 3, length: 4, address: "+15550001111" }] });
  expect(send.mock.calls[0]?.[2]).toEqual({ guid: "inbound", part: 2 });
  expect(send.mock.calls[0]?.[3]).toBeDefined();
  expect(send.mock.calls[0]?.[4]).toBe("key");
  expect(result).toMatchObject({ kind: "send", message: { text: "Hi Alex", attachments: [], mentions: [{ start: 3, length: 4 }] } });
  await expect(messagingHandlers.send.execute(h.context, { kind: "send", text: " " })).rejects.toThrow("empty message");
});

test("suggested react keeps inbound, membership and part guards", async () => {
  const h = harness();
  const result = await messagingHandlers.react.execute(h.context, { kind: "react", messageGuid: "inbound", reaction: "love", remove: false, suggested: true });
  expect(result).toEqual({ kind: "react", ok: true });
  const sent = await h.commands.send(CHAT, { text: "mine" });
  if (!sent.ok) throw new Error(sent.error);
  const payload = { kind: "react" as const, messageGuid: sent.value.guid, reaction: "like", remove: false, suggested: true };
  await expect(messagingHandlers.react.execute(h.context, payload)).rejects.toThrow("not valid");
  await expect(messagingHandlers.react.execute(h.context, { ...payload, messageGuid: "inbound", partIndex: 1 })).rejects.toThrow("not reactable");
  await expect(messagingHandlers.react.execute({ ...h.context, chatGuid: "iMessage;-;other" }, { ...payload, messageGuid: "inbound" })).rejects.toThrow("not valid");
});

test("an emoji reaction sends its bare emoji, and only where BlueBubbles says it can", async () => {
  const blocked = harness();
  const payload = { kind: "react" as const, messageGuid: "inbound", reaction: "emoji:🫶🏽", remove: false };
  await expect(messagingHandlers.react.execute(blocked.context, payload)).rejects.toThrow("can't send emoji reactions");

  const h = harness(CHAT, true, true);
  const react = spyOn(h.bb, "react");
  const wire = (call: number) => (react.mock.calls[call] as unknown as unknown[] | undefined)?.slice(0, 3);
  await messagingHandlers.react.execute(h.context, payload);
  expect(wire(0)).toEqual([CHAT, "inbound", "🫶🏽"]);
  h.bb.appendMessage(CHAT, { guid: "mine", isFromMe: true, dateCreated: 200, text: "Reacted 🫶🏽 to “hi”",
    associatedMessageGuid: "p:0/inbound", associatedMessageType: "2006", chats: [{ guid: CHAT }] });
  await messagingHandlers.react.execute(h.context, { ...payload, remove: true });
  expect(wire(1)).toEqual([CHAT, "inbound", "-🫶🏽"]);
});

test("sendContact builds the vCard and preserves caption and message result", async () => {
  const h = harness();
  const attachment = spyOn(h.bb, "sendAttachmentWithCaption").mockResolvedValue({ ok: true, value: { ...h.raw, guid: "card", isFromMe: true } });
  const result = await messagingHandlers.sendContact.execute(h.context, { kind: "sendContact", name: "Alex", address: "alex@example.com", caption: "  Hello  " });
  expect(result).toMatchObject({ kind: "sendContact", message: { guid: "card", chatGuid: CHAT } });
  const args = attachment.mock.calls[0] as unknown as [string, string, Uint8Array, string];
  expect(args.slice(0, 2)).toEqual([CHAT, "Alex.vcf"]);
  expect(new TextDecoder().decode(args[2])).toBe("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Alex\r\nN:Alex;;;;\r\nEMAIL;TYPE=INTERNET:alex@example.com\r\nEND:VCARD\r\n");
  expect(args[3]).toBe("Hello");
  await messagingHandlers.sendContact.execute(h.context, { kind: "sendContact", name: "A;B", address: "+15550001111" });
  expect(new TextDecoder().decode((attachment.mock.calls[1] as unknown as [string, string, Uint8Array])[2])).toContain("TEL;TYPE=CELL:+15550001111");
  await expect(messagingHandlers.sendContact.execute(h.context, { kind: "sendContact", name: "", address: "x" })).rejects.toThrow("name and address");
});

test("createChat is global, verifies recipients and exact text, and mirrors before returning", async () => {
  const h = harness();
  const context = { ...h.context, chatGuid: null };
  const result = await messagingHandlers.createChat.execute(context, { kind: "createChat", addresses: ["+15550002222"], text: "hello" });
  expect(result).toMatchObject({ kind: "createChat", conversationId: expect.any(String), chatGuid: "iMessage;-;+15550002222", service: "iMessage", isGroup: false, participants: ["+15550002222"], message: { text: "hello", service: "iMessage" } });
  expect(h.ingest.calls.map((call) => call.kind)).toEqual(["conversations", "messages"]);
  expect(h.ingest.calls.at(-1)?.body).toMatchObject({ messages: [{ guid: result.message.guid, imessage: { chatGuid: result.chatGuid } }] });
  for (const body of [{ addresses: [], text: "hi" }, { addresses: ["+15550001111", "+1 (555) 000-1111"], text: "hi" }, { addresses: ["x"], text: " hi " }]) {
    await expect(messagingHandlers.createChat.execute(context, { kind: "createChat", ...body })).rejects.toThrow();
  }
  await expect(messagingHandlers.createChat.execute(h.context, { kind: "createChat", addresses: ["x"], text: "hi" })).rejects.toThrow("global");
  const original = h.bb.createChat.bind(h.bb);
  spyOn(h.bb, "createChat").mockImplementation(async (addresses, text, service) => {
    const chat = await original(addresses, text, service);
    if (!chat.ok) return chat;
    return { ok: true, value: { ...chat.value, lastMessage: { ...chat.value.lastMessage!, text: "wrong" } } };
  });
  await expect(messagingHandlers.createChat.execute(context, { kind: "createChat", addresses: ["new"], text: "exact" })).rejects.toThrow("invalid sent message");
});

test("createChat forwards explicit SMS service and returns SMS in the result", async () => {
  const h = harness();
  const context = { ...h.context, chatGuid: null };
  const create = spyOn(h.bb, "createChat");
  const result = await messagingHandlers.createChat.execute(context, {
    kind: "createChat",
    addresses: ["+15550003333"],
    text: "hello sms",
    service: "SMS",
  });
  expect(create).toHaveBeenCalledWith(["+15550003333"], "hello sms", "SMS");
  expect(result).toMatchObject({
    kind: "createChat",
    conversationId: expect.any(String),
    chatGuid: "SMS;-;+15550003333",
    service: "SMS",
    isGroup: false,
    participants: ["+15550003333"],
    message: { text: "hello sms", service: "SMS" },
  });
  expect(h.ingest.calls.map((call) => call.kind)).toEqual(["conversations", "messages"]);
  expect(h.ingest.calls.at(-1)?.body).toMatchObject({
    messages: [{ guid: result.message.guid, imessage: { chatGuid: "SMS;-;+15550003333", service: "SMS" } }],
  });
});

test("createChat rejects an incorrect recipient set and reports mirror failure as unknown", async () => {
  const h = harness();
  const context = { ...h.context, chatGuid: null };
  const original = h.bb.createChat.bind(h.bb);
  const create = spyOn(h.bb, "createChat").mockImplementation(async (addresses, text) => {
    const result = await original(addresses, text);
    if (!result.ok) return result;
    return { ok: true, value: { ...result.value, participants: [{ address: "wrong" }] } };
  });
  await expect(messagingHandlers.createChat.execute(context, { kind: "createChat", addresses: ["new"], text: "exact" })).rejects.toThrow("do not match");
  create.mockRestore();
  h.ingest.fail = "messages";
  await expect(messagingHandlers.createChat.execute(context, { kind: "createChat", addresses: ["new"], text: "exact" })).rejects.toBeInstanceOf(UnknownSendError);
});

test("participant and leaveGroup refresh the mirror and respect private API failures", async () => {
  const h = harness(GROUP);
  const reads = h.bb.calls.queryChats;
  const add = spyOn(h.bb, "addParticipant");
  const remove = spyOn(h.bb, "removeParticipant");
  expect(await messagingHandlers.participant.execute(h.context, { kind: "participant", address: "person", action: "add" })).toEqual({ kind: "participant", ok: true });
  expect(add).toHaveBeenCalledWith(GROUP, "person");
  expect(await messagingHandlers.participant.execute(h.context, { kind: "participant", address: "person", action: "remove" })).toEqual({ kind: "participant", ok: true });
  expect(remove).toHaveBeenCalledWith(GROUP, "person");
  expect(await messagingHandlers.leaveGroup.execute(h.context)).toEqual({ kind: "leaveGroup", ok: true });
  expect(h.bb.calls.queryChats - reads).toBe(3);
  const disabled = harness(GROUP, false);
  await expect(messagingHandlers.participant.execute(disabled.context, { kind: "participant", address: "person", action: "add" })).rejects.toThrow("private API disabled");
  await expect(messagingHandlers.leaveGroup.execute(disabled.context)).rejects.toThrow("private API disabled");
});

test("deleteChat removes feedback and the requested alias and does not reappear on reconcile", async () => {
  const h = harness();
  let deleted = false;
  const originalChats = h.bb.queryChats.bind(h.bb);
  const originalMessages = h.bb.queryMessages.bind(h.bb);
  const originalChat = h.bb.getChat.bind(h.bb);
  spyOn(h.bb, "getChat").mockImplementation(async (guid) => deleted && guid === CHAT ? { ok: false, error: "no such chat" } : originalChat(guid));
  spyOn(h.bb, "queryChats").mockImplementation(async (...args) => deleted ? { ok: true, value: [] } : originalChats(...args));
  spyOn(h.bb, "queryMessages").mockImplementation(async (...args) => deleted ? { ok: true, value: [{ ...h.raw, chats: [] }] } : originalMessages(...args));
  spyOn(h.bb, "deleteChat").mockImplementation(async () => { deleted = true; return { ok: true, value: undefined }; });
  const feedback = spyOn(h.db, "deleteSuggestionLearningFor");
  await h.writer.refreshChats();
  const post = h.ingest.post.bind(h.ingest);
  const deletions: string[] = [];
  h.ingest.post = (async (kind: string, body: { chatGuid?: string }) => {
    if (kind === "deleteChat") { deletions.push(body.chatGuid!); return { done: true }; }
    return post(kind as Parameters<typeof post>[0], body as Parameters<typeof post>[1]);
  }) as typeof h.ingest.post;
  expect(await messagingHandlers.deleteChat.execute(h.context, { kind: "deleteChat", chatGuid: CHAT })).toEqual({ kind: "deleteChat", ok: true });
  expect(deletions).toEqual([CHAT]);
  expect(feedback).toHaveBeenCalledWith([h.context.row.conversationId, CHAT]);
  expect(h.writer.conversationIds.has(CHAT)).toBe(false);
  h.ingest.calls.length = 0;
  const bridge = new ReconcileBridge(h.writer, { dbPath: "/nonexistent/overlay", bbUrl: "test", convexSiteUrl: "test" }, { chatDbPath: "/nonexistent/chat.db" });
  try {
    await bridge.flush();
    expect(h.ingest.calls.some((call) => call.kind === "conversations" || call.kind === "messages")).toBe(false);
  } finally { bridge.stop(); }
  await expect(h.writer.postMessages([h.raw])).rejects.toThrow("no such chat");
  expect(h.writer.conversationIds.has(CHAT)).toBe(false);
  await expect(messagingHandlers.deleteChat.execute(h.context, { kind: "deleteChat", chatGuid: "other" })).rejects.toThrow("not in this conversation");
});

test("FaceTime creates and sends the link and returns the message", async () => {
  const h = harness(GROUP);
  expect(await messagingHandlers.createFaceTimeLink.execute(h.context)).toMatchObject({ kind: "createFaceTimeLink", message: { isFromMe: true, text: expect.stringContaining("facetime.apple.com") } });
  const disabled = harness(GROUP, false);
  await expect(messagingHandlers.createFaceTimeLink.execute(disabled.context)).rejects.toThrow("private API disabled");
  spyOn(h.bb, "sendText").mockRejectedValue(new Error("socket closed"));
  await expect(messagingHandlers.createFaceTimeLink.execute(h.context)).rejects.toBeInstanceOf(UnknownSendError);
});

test("markRead skips BlueBubbles when an inbound message arrived after the read was queued", async () => {
  const h = harness();
  await h.writer.refreshChats();
  const markRead = spyOn(h.commands, "markRead");
  const context = { ...h.context, row: { ...h.context.row, createdAt: 10_000 } };
  await h.writer.postMessages([
    { guid: "late-in", originalROWID: 99, text: "just arrived", dateCreated: 15_000, isFromMe: false, chats: [{ guid: CHAT }] },
  ]);
  expect(await messagingHandlers.markRead.execute(context)).toEqual({ kind: "markRead", ok: true });
  expect(markRead).not.toHaveBeenCalled();
});

test("react sends tapback to the sibling chat that actually owns the target message and unsend/edit/delete transport errors throw UnknownSendError", async () => {
  const h = harness();
  const SIBLING = "SMS;-;+15550001111";
  const bb = new FakeBlueBubbles({
    chats: [
      { guid: CHAT, messages: [] },
      { guid: SIBLING, messages: [{ guid: "sms-msg", originalROWID: 2, text: "from sms", dateCreated: 5000, isFromMe: false, chats: [{ guid: SIBLING }] }] },
    ],
  });
  const writer = new MessageWriter({ bb, db: new OverlayDb(":memory:"), ingest: h.ingest });
  await writer.refreshChats();
  const commands = new ChatCommands(bb, new ContactBook(bb));
  const reactSpy = spyOn(bb, "react");
  const ctx = { ...h.context, chatGuid: CHAT, commands, writer };
  await messagingHandlers.react.execute(ctx, { kind: "react", messageGuid: "sms-msg", reaction: "love", remove: false });
  expect(reactSpy).toHaveBeenCalledWith(SIBLING, "sms-msg", "love", 0);

  spyOn(bb, "unsend").mockRejectedValue(new Error("socket dropped"));
  spyOn(bb, "edit").mockRejectedValue(new Error("socket dropped"));
  spyOn(bb, "deleteMessage").mockRejectedValue(new Error("socket dropped"));
  await expect(messagingHandlers.unsend.execute(ctx, { kind: "unsend", messageGuid: "sms-msg" })).rejects.toBeInstanceOf(UnknownSendError);
  await expect(messagingHandlers.edit.execute(ctx, { kind: "edit", messageGuid: "sms-msg", text: "edited" })).rejects.toBeInstanceOf(UnknownSendError);
  await expect(messagingHandlers.delete.execute(ctx, { kind: "delete", messageGuid: "sms-msg" })).rejects.toBeInstanceOf(UnknownSendError);
});
