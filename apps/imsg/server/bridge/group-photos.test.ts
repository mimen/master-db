import { expect, spyOn, test } from "bun:test";
import type { BBChat } from "../bb-types";
import { OverlayDb } from "../db";
import { FakeBlueBubbles } from "../bluebubbles-fake";
import { FakeIngest } from "./fake-ingest";
import { GroupPhotoMirror } from "./group-photos";
import { LiveBridge, MessageWriter } from "./live";

const group = (guid: string | null): BBChat => ({ guid: "iMessage;+;friends", participants: [{ address: "+16195551234" }], properties: [{ groupPhotoGuid: guid }] });
const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
function fixture() {
  const db = new OverlayDb(":memory:");
  const ingest = new FakeIngest();
  const downloaded: string[] = [];
  const bb = { downloadAttachment: async (guid: string) => { downloaded.push(guid); return new Response(bytes); } };
  return { db, ingest, downloaded, bb, mirror: new GroupPhotoMirror(bb, db, ingest) };
}

test("uploads only changed group photo GUIDs, including across restarts, and clears removal", async () => {
  const { db, bb, ingest, downloaded, mirror } = fixture();
  let restarted: GroupPhotoMirror | undefined;
  try {
    mirror.observe([group("p1"), { guid: "iMessage;-;+16195551234", properties: [{ groupPhotoGuid: "dm-photo" }] }]);
    await mirror.flush();
    expect(downloaded).toEqual(["p1"]);
    expect(ingest.uploads).toEqual([{ bytes: 4, contentType: "image/png" }]);
    expect(ingest.calls).toMatchObject([{ kind: "groupPhoto", body: { guid: "p1", storageId: "storage-1", chatGuid: "iMessage;+;friends" } }]);
    mirror.observe([group("p1")]);
    await mirror.flush();
    mirror.stop();
    restarted = new GroupPhotoMirror(bb, db, ingest);
    restarted.observe([group("p1")]);
    await restarted.flush();
    expect(downloaded).toEqual(["p1"]);
    expect(ingest.calls).toHaveLength(1);
    restarted.observe([group("p2")]);
    await restarted.flush();
    expect(downloaded).toEqual(["p1", "p2"]);
    restarted.observe([group(null)]);
    await restarted.flush();
    expect(ingest.calls.at(-1)).toMatchObject({ kind: "groupPhoto", body: { guid: null } });
    restarted.observe([group(null)]);
    await restarted.flush();
    expect(ingest.calls).toHaveLength(3);
  } finally { mirror.stop(); restarted?.stop(); }
});

test("retries linking the stored upload after an ingest failure without downloading again", async () => {
  const { db, bb, ingest, downloaded, mirror } = fixture();
  const log = spyOn(console, "error").mockImplementation(() => {});
  let restarted: GroupPhotoMirror | undefined;
  try {
    ingest.fail = "groupPhoto";
    mirror.observe([group("p1")]);
    await mirror.flush();
    mirror.stop();
    ingest.fail = null;
    restarted = new GroupPhotoMirror(bb, db, ingest);
    restarted.observe([group("p1")]);
    await restarted.flush();
    expect(downloaded).toEqual(["p1"]);
    expect(ingest.uploads).toHaveLength(1);
    expect(ingest.calls).toHaveLength(2);
    expect(ingest.calls[1]).toEqual(ingest.calls[0]);
  } finally { mirror.stop(); restarted?.stop(); log.mockRestore(); }
});

test("startup and group-change events mirror photos after conversations are ingested", async () => {
  const db = new OverlayDb(":memory:");
  const bb = new FakeBlueBubbles({ chats: [{ ...group("p1"), messages: [] }] });
  const download = spyOn(bb, "downloadAttachment").mockImplementation(async () => new Response(bytes));
  const chats = spyOn(bb, "queryChats").mockResolvedValue({ ok: true, value: [group("p1")] });
  const ingest = new FakeIngest();
  const writer = new MessageWriter({ bb, db, ingest });
  const mirror = new GroupPhotoMirror(bb, db, ingest);
  writer.onChats = (chats) => mirror.observe(chats);
  const live = new LiveBridge(writer);
  try {
    await live.flush();
    await mirror.flush();
    expect(ingest.calls.map((call) => call.kind)).toEqual(["conversations", "groupPhoto"]);
    chats.mockResolvedValue({ ok: true, value: [group("p2")] });
    bb.emit({ kind: "group-changed" });
    await live.flush();
    await mirror.flush();
    expect(ingest.calls.map((call) => call.kind)).toEqual(["conversations", "groupPhoto", "groupPhoto"]);
    expect(ingest.calls.at(-1)).toMatchObject({ body: { guid: "p2" } });
  } finally { live.stop(); mirror.stop(); download.mockRestore(); chats.mockRestore(); }
});

test("one failing group photo does not block mirroring subsequent group photos", async () => {
  const { db, ingest, mirror } = fixture();
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const err = spyOn(console, "error").mockImplementation(() => {});
  const bad = { guid: "iMessage;+;bad", displayName: "Bad", participants: [{ address: "+15550001111" }, { address: "+15550002222" }], properties: [{ groupPhotoGuid: "bad-photo" }] };
  const good = { guid: "iMessage;+;good", displayName: "Good", participants: [{ address: "+15550003333" }, { address: "+15550004444" }], properties: [{ groupPhotoGuid: "good-photo" }] };
  const isolated = new GroupPhotoMirror(
    {
      downloadAttachment: async (guid) => guid === "bad-photo" ? new Response("missing", { status: 404 }) : new Response(bytes),
    },
    db,
    ingest,
  );
  try {
    isolated.observe([bad, good]);
    await isolated.flush();
    expect(ingest.calls.some((call) => call.kind === "groupPhoto" && (call.body as { chatGuid: string }).chatGuid === "iMessage;+;good")).toBe(true);
  } finally {
    mirror.stop();
    isolated.stop();
    warn.mockRestore();
    err.mockRestore();
  }
});

test("a photo BlueBubbles can't serve is asked for once an hour, while a dropped connection is retried at once", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const err = spyOn(console, "error").mockImplementation(() => {});
  let now = 1_000_000;
  let connected = true;
  const asked: string[] = [];
  const mirror = new GroupPhotoMirror({
    downloadAttachment: async (guid) => {
      asked.push(guid);
      if (!connected) throw new Error("Unable to connect");
      return guid === "bad" ? new Response("missing", { status: 404 }) : new Response(bytes);
    },
  }, new OverlayDb(":memory:"), new FakeIngest(), () => now);
  try {
    for (let refresh = 0; refresh < 5; refresh++) {
      mirror.observe([group("bad")]);
      await mirror.flush();
      await mirror.flush();
      now += 2 * 60_000;
    }
    expect(asked).toEqual(["bad"]);
    now += 60 * 60_000;
    mirror.observe([group("bad")]);
    await mirror.flush();
    expect(asked).toEqual(["bad", "bad"]);

    asked.length = 0;
    connected = false;
    mirror.observe([group("good")]);
    await mirror.flush();
    connected = true;
    await mirror.flush();
    expect(asked).toEqual(["good", "good"]);
  } finally { mirror.stop(); warn.mockRestore(); err.mockRestore(); }
});
