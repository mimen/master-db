import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BBMessage } from "../bb-types";
import { FakeBlueBubbles } from "../bluebubbles-fake";
import { OverlayDb } from "../db";
import { FakeIngest } from "./fake-ingest";
import { LiveBridge, mergeMessage, MessageWriter } from "./live";
import { unnamed } from "./mapper";

const CHAT = "iMessage;-;+15550001111";
const stops: (() => void)[] = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); });

export function fixture(db = new OverlayDb(":memory:")) {
  const raw: BBMessage = { guid: "m1", originalROWID: 8, text: "hello", dateCreated: Date.now(),
    attachments: [{ guid: "a1", transferState: 5 }], chats: [{ guid: CHAT }] };
  const bb = new FakeBlueBubbles({ chats: [{ guid: CHAT, participants: [{ address: "+15550001111" }], messages: [raw] }] });
  const ingest = new FakeIngest();
  const writer = new MessageWriter({ bb, db, ingest });
  return { raw, bb, db, ingest, writer, chatGuid: CHAT };
}

test("new messages use warmed conversation ids, batch bursts and preserve the existing listener", async () => {
  const { raw, bb, ingest, writer } = fixture();
  let existingEvents = 0;
  const unsubscribe = bb.onEvent(() => existingEvents++);
  const live = new LiveBridge(writer);
  stops.push(() => { live.stop(); unsubscribe(); });
  await live.flush();
  ingest.calls.length = 0;
  bb.emit({ kind: "new-message", message: raw });
  bb.emit({ kind: "new-message", message: raw });
  await Bun.sleep(150);
  const calls = ingest.calls.filter((call) => call.kind === "messages");
  expect(calls).toHaveLength(1);
  expect(calls[0].body.messages).toMatchObject([{ guid: "m1", conversationId: ingest.id, sourceVersion: 8001 }]);
  expect(ingest.calls.find((call) => call.kind === "attachments")?.body).toMatchObject({ attachments: [{ guid: "a1", sourceVersion: 8001 }] });
  expect(existingEvents).toBe(2);
  expect(live.pending).toBe(0);
});

test("updates increase durable versions across restarts, and an update Convex already accepted is not posted again", async () => {
  const dir = await mkdtemp(join(tmpdir(), "comma-version-"));
  try {
    const path = join(dir, "overlay.db");
    const first = fixture(new OverlayDb(path));
    const live = new LiveBridge(first.writer);
    await live.flush();
    first.bb.emit({ kind: "new-message", message: first.raw });
    await live.flush();
    live.stop();
    const next = fixture(new OverlayDb(path));
    const restarted = new LiveBridge(next.writer);
    stops.push(() => restarted.stop());
    await restarted.flush();
    const update = { ...next.raw, text: "edited", dateEdited: Date.now(), dateRead: Date.now() };
    next.bb.emit({ kind: "updated-message", message: update });
    await restarted.flush();
    next.bb.emit({ kind: "updated-message", message: update });
    await restarted.flush();
    expect(next.ingest.calls.filter((call) => call.kind === "messages").map((call) =>
      call.body.messages[0].sourceVersion)).toEqual([8002]);
    for (let i = 0; i < 1001; i++) next.db.bridgeVersion("many", String(i), 1000);
    expect(next.db.bridgeVersion("many", "last", 1000)).toBe(2002);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("unknown chats resolve before messages and group changes re-upsert conversations", async () => {
  const { raw, bb, ingest, writer } = fixture();
  const query = spyOn(bb, "queryChats").mockResolvedValueOnce({ ok: true, value: [] });
  const live = new LiveBridge(writer);
  stops.push(() => live.stop());
  await live.flush();
  bb.emit({ kind: "new-message", message: raw });
  await live.flush();
  expect(ingest.calls.map((call) => call.kind)).toEqual(["conversations", "messages", "attachments", "sync"]);
  const reads = bb.calls.queryChats;
  bb.emit({ kind: "group-changed" });
  await live.flush();
  expect(bb.calls.queryChats).toBe(reads + 1);
  query.mockRestore();
});

test("send errors are mirrored and failed ingest retains the batch without throwing", async () => {
  const { raw, bb, ingest, writer } = fixture();
  const log = spyOn(console, "error").mockImplementation(() => {});
  const live = new LiveBridge(writer);
  stops.push(() => { live.stop(); log.mockRestore(); });
  await live.flush();
  ingest.fail = "messages";
  expect(() => bb.emit({ kind: "message-send-error", message: { guid: raw.guid, error: 42 } })).not.toThrow();
  await live.flush();
  expect(live.pending).toBeGreaterThan(0);
  ingest.fail = null;
  await live.flush();
  const calls = ingest.calls.filter((call) => call.kind === "messages");
  expect(calls.map((call) => call.body.messages[0].sourceVersion)).toEqual([8001, 8001]);
  expect(calls.at(-1)?.body.messages[0]).toMatchObject({ imessage: { error: 42 }, text: "hello", attachmentGuids: ["a1"] });
  expect(live.pending).toBe(0);
});

test("a refresh posts only the conversations that changed", async () => {
  const { writer, bb, ingest, chatGuid } = fixture();
  await writer.refreshChats();
  await writer.refreshChats();
  expect(ingest.calls.filter((call) => call.kind === "conversations")).toHaveLength(1);
  bb.appendMessage(chatGuid, { guid: "m2", originalROWID: 9, text: "later", dateCreated: Date.now() + 1000, chats: [{ guid: chatGuid }] });
  await writer.refreshChats();
  const posts = ingest.calls.filter((call) => call.kind === "conversations");
  expect(posts).toHaveLength(2);
  expect(posts[1].body.conversations.map((row) => row.lastMessage?.text)).toEqual(["later"]);
});

test("message and attachment batches never exceed 200 rows", async () => {
  const { writer, raw, ingest } = fixture();
  await writer.refreshChats();
  await writer.postMessages(Array.from({ length: 205 }, (_, i) => ({ ...raw, guid: `batch-${i}`, originalROWID: i + 1,
    attachments: [{ guid: `file-${i}`, transferState: 5 }] })));
  expect(ingest.calls.filter((call) => call.kind === "messages").map((call) => call.body.messages.length)).toEqual([200, 5]);
  expect(ingest.calls.filter((call) => call.kind === "attachments").map((call) => call.body.attachments.length)).toEqual([200, 5]);
});

test("a group change during a refresh is not lost", async () => {
  const { writer, bb } = fixture();
  const live = new LiveBridge(writer);
  stops.push(() => live.stop());
  await live.flush();
  const original = bb.queryChats.bind(bb);
  let release: () => void = () => {};
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const read = spyOn(bb, "queryChats").mockImplementationOnce(async () => {
    await blocked;
    return original();
  });
  bb.emit({ kind: "group-changed" });
  const flushing = live.flush();
  await Bun.sleep(5);
  bb.emit({ kind: "group-changed" });
  release();
  await flushing;
  expect(read).toHaveBeenCalledTimes(2);
  read.mockRestore();
});

test("siblings and the conversation row follow the Convex conversation each chat mirrored into", async () => {
  const SMS = "SMS;-;+15550001111";
  const OTHER = "iMessage;-;+15550002222";
  const chat = (guid: string, address: string, dateCreated: number) => ({ guid, participants: [{ address }],
    messages: [{ guid: `${guid}-m`, originalROWID: dateCreated, text: "hi", dateCreated, chats: [{ guid }] }] });
  const bb = new FakeBlueBubbles({ chats: [chat(CHAT, "+15550001111", 2000), chat(SMS, "+15550001111", 1000), chat(OTHER, "+15550002222", 3000)] });
  const ingest = new FakeIngest();
  const post = ingest.post.bind(ingest);
  spyOn(ingest, "post").mockImplementation((async (kind: string, body: never) => kind === "conversations"
    ? Object.fromEntries((body as { conversations: Array<{ conversationKey: string; chats: Array<{ chatGuid: string }> }> }).conversations
      .flatMap((row) => row.chats.map((chat) => [chat.chatGuid, row.conversationKey])))
    : post(kind as never, body)) as never);
  const writer = new MessageWriter({ bb, db: new OverlayDb(":memory:"), ingest });
  expect(writer.siblingGuids(CHAT)).toEqual([CHAT]);
  await writer.refreshChats();
  expect(writer.siblingGuids(SMS).toSorted()).toEqual([CHAT, SMS].toSorted());
  expect(writer.siblingGuids(OTHER)).toEqual([OTHER]);
  const names = { ...unnamed, lookup: (address: string) => address === "+15550001111" ? "Alex" : null };
  // The newest sibling speaks for the conversation, named through the caller's source.
  expect(writer.conversation(SMS, names)).toMatchObject({ guid: CHAT, displayName: "Alex", isGroup: false,
    participants: [{ address: "+15550001111", name: "Alex" }] });
  expect(writer.conversation("iMessage;-;missing", names)).toBeUndefined();
});

test("a message BlueBubbles can never read is dropped after a few reads, and the messages behind it still land", async () => {
  const { raw, bb, ingest, writer } = fixture();
  const log = spyOn(console, "error").mockImplementation(() => {});
  spyOn(console, "warn").mockImplementation(() => {});
  const live = new LiveBridge(writer);
  stops.push(() => { live.stop(); log.mockRestore(); });
  await live.flush();
  bb.emit({ kind: "new-message", message: { guid: "ghost", chats: [{ guid: CHAT }] } });
  bb.emit({ kind: "new-message", message: raw });
  await live.flush();
  expect(ingest.calls.filter((call) => call.kind === "messages").flatMap((call) => call.body.messages.map((row) => row.guid))).toEqual(["m1"]);
  for (let read = 0; read < 10 && live.pending; read++) await live.flush();
  expect(live.pending).toBe(0);
  expect(log.mock.calls.some(([line]) => String(line).includes("dropping ghost"))).toBe(true);
});

test("rememberOutboxSend persists across a writer restart on the same OverlayDb", async () => {
  const { bb, ingest } = fixture();
  const db = new OverlayDb(":memory:");
  const first = new MessageWriter({ bb, db, ingest });
  first.rememberOutboxSend("client-key-1");

  const restarted = new MessageWriter({ bb, db, ingest });
  await restarted.refreshChats();
  const posted = await restarted.postMessages([
    { guid: "echo-1", originalROWID: 10, text: "hi", dateCreated: 5_000, tempGuid: "client-key-1", chats: [{ guid: CHAT }] },
    { guid: "echo-other", originalROWID: 11, text: "other", dateCreated: 5_001, tempGuid: "not-a-send", chats: [{ guid: CHAT }] },
  ]);
  expect(posted.find((m) => m.guid === "echo-1")?.clientKey).toBe("client-key-1");
  expect(posted.find((m) => m.guid === "echo-other")?.clientKey).toBeUndefined();
});

test("mergeMessage preserves hydrated REST fields over sparse or empty socket fields while keeping newer edits and errors", () => {
  const hydrated: BBMessage = {
    guid: "m1",
    originalROWID: 42,
    text: "hydrated text",
    attributedBody: [{ string: "body" }],
    attachments: [{ guid: "a1", transferState: 5 }],
    chats: [{ guid: CHAT }],
    error: 0,
  };
  const sparse: BBMessage = {
    guid: "m1",
    originalROWID: undefined,
    text: "",
    attributedBody: undefined,
    attachments: [],
    chats: [],
    tempGuid: "temp-1",
    error: 22,
  };
  const merged = mergeMessage(hydrated, sparse);
  expect(merged.originalROWID).toBe(42);
  expect(merged.text).toBe("hydrated text");
  expect(merged.attributedBody).toEqual([{ string: "body" }]);
  expect(merged.attachments).toEqual([{ guid: "a1", transferState: 5 }]);
  expect(merged.chats).toEqual([{ guid: CHAT }]);
  expect(merged.tempGuid).toBe("temp-1");
  expect(merged.error).toBe(22);
});

test("postMessages skips confirmed 404 chats but never drops messages on transient getChat errors even after 3 tries", async () => {
  const { bb, db, ingest } = fixture();
  const writer = new MessageWriter({ bb, db, ingest });
  const transientGuid = "iMessage;-;+14045551234";
  spyOn(bb, "getChat").mockImplementation(async (guid) => {
    if (guid === transientGuid) return { ok: false, error: `503: backend busy for ${transientGuid}` };
    return { ok: false, error: "404: Chat not found" };
  });
  for (let i = 0; i < 4; i++) {
    await expect(writer.postMessages([{ guid: `t-${i}`, originalROWID: 50 + i, text: "keep", dateCreated: 1000, chats: [{ guid: transientGuid }] }])).rejects.toThrow("503:");
  }
  const skipped = await writer.postMessages([{ guid: "gone-1", originalROWID: 60, text: "missing", dateCreated: 1000, chats: [{ guid: "iMessage;-;+15550009999" }] }]);
  expect(skipped).toEqual([]);
});

const postedGuids = (ingest: FakeIngest) =>
  ingest.calls.filter((call) => call.kind === "messages").flatMap((call) => call.body.messages.map((row) => row.guid));

/** A second chat the directory lacks, which BlueBubbles answers with `error` until `recover` is called. */
function withUnreadableChat(bb: FakeBlueBubbles, message: BBMessage, error = "500: Internal Server Error") {
  const guid = message.chats![0]!.guid;
  bb.appendMessage(guid, message);
  const read = bb.getChat.bind(bb);
  let broken = true;
  spyOn(bb, "getChat").mockImplementation(async (asked) => {
    if (asked !== guid) return read(asked);
    return broken ? { ok: false, error } : { ok: true, value: { guid, participants: [{ address: "+15550002222" }] } };
  });
  return { recover: () => { broken = false; } };
}

test("a chat BlueBubbles answers with a 500 holds back only its own messages, and they land once it reads", async () => {
  const { raw, bb, ingest, writer } = fixture();
  const log = spyOn(console, "error").mockImplementation(() => {});
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const stuck: BBMessage = { guid: "stuck", originalROWID: 9, text: "hi", dateCreated: Date.now(), chats: [{ guid: "iMessage;-;+15550002222" }] };
  const chat = withUnreadableChat(bb, stuck);
  const live = new LiveBridge(writer);
  stops.push(() => { live.stop(); log.mockRestore(); warn.mockRestore(); });
  await live.flush();
  bb.emit({ kind: "new-message", message: stuck });
  bb.emit({ kind: "new-message", message: raw });
  await live.flush();
  expect(postedGuids(ingest)).toEqual(["m1"]);
  chat.recover();
  await live.flush();
  expect(postedGuids(ingest)).toEqual(["m1", "stuck"]);
  expect(live.pending).toBe(0);
});
