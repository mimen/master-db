import { afterEach, expect, test } from "bun:test";
import type { BBMessage } from "../bb-types";
import { FakeBlueBubbles, type FakeChatSeed } from "../bluebubbles-fake";
import { OverlayDb } from "../db";
import { FakeIngest } from "./fake-ingest";
import { MessageWriter } from "./live";
import { ReconcileBridge } from "./reconcile";

/**
 * Rows the bridge posts per reconcile tick on a production-sized mirror: about 1,100 chats (six 200-row
 * conversation batches) and 41 messages in the last 24 hours, 37 plain and 4 tapbacks, as production's
 * reconcile re-post carried (41 to 42 documents per upsertMessages call). Each line prints as `site=` for the
 * convex-reads hillclimb ledger.
 */

const T0 = 2_000_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const CHATS = 1_100;
const stops: (() => void)[] = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); });

const chatGuid = (i: number) => `iMessage;-;+1555${String(i).padStart(7, "0")}`;

function mirror() {
  const chats: FakeChatSeed[] = Array.from({ length: CHATS }, (_, i) => ({
    guid: chatGuid(i),
    participants: [{ address: chatGuid(i).slice(11) }],
    messages: [{ guid: `old-${i}`, originalROWID: i + 1, text: "older history", dateCreated: T0 - 30 * 24 * HOUR - i * MIN }],
  }));
  let rowid = CHATS;
  for (let i = 0; i < 41; i++) {
    const chat = chats[i % 12]!;
    const tapback = i >= 37;
    const message: BBMessage = tapback
      ? { guid: `tap-${i}`, originalROWID: ++rowid, dateCreated: T0 - 23 * HOUR + i * 30 * MIN,
        associatedMessageGuid: `p:0/recent-${i - 37}`, associatedMessageType: "love", isFromMe: true }
      : { guid: `recent-${i}`, originalROWID: ++rowid, text: `message ${i}`, dateCreated: T0 - 23 * HOUR + i * 30 * MIN,
        isFromMe: i % 3 === 0, handle: { address: chat.participants![0]!.address } };
    chat.messages.push(message);
  }
  const bb = new FakeBlueBubbles({ chats });
  const db = new OverlayDb(":memory:");
  db.setBridgeCursor("http://convex|http://bb", rowid);
  const ingest = new FakeIngest();
  let now = T0;
  const writer = new MessageWriter({ bb, db, ingest, now: () => now });
  const reconcile = new ReconcileBridge(writer, { dbPath: "/nonexistent/overlay", bbUrl: "http://bb", convexSiteUrl: "http://convex" },
    { now: () => now, chatDbPath: "/nonexistent/chat.db" });
  stops.push(() => reconcile.stop());
  /** Runs one reconcile tick at `at` and counts the rows it posted. */
  const tick = async (at: number) => {
    now = at;
    const from = ingest.calls.length;
    reconcile.request();
    await reconcile.flush();
    const posted = ingest.calls.slice(from);
    return {
      conversations: posted.flatMap((call) => call.kind === "conversations" ? call.body.conversations : []).length,
      messages: posted.flatMap((call) => call.kind === "messages" ? call.body.messages : []).length,
      calls: posted.filter((call) => call.kind === "conversations" || call.kind === "messages").length,
    };
  };
  return { bb, tick, rowid: () => ++rowid };
}

test("a reconcile tick posts only rows that changed since Convex accepted them, and every row once a day", async () => {
  const { bb, tick, rowid } = mirror();
  const startup = await tick(T0);
  const steady = await tick(T0 + 2 * MIN);
  const hourly = await tick(T0 + 61 * MIN);
  bb.appendMessage(chatGuid(0), { guid: "new-1", originalROWID: rowid(), text: "new", dateCreated: T0 + 62 * MIN, chats: [{ guid: chatGuid(0) }] });
  const arrival = await tick(T0 + 63 * MIN);
  const beforeDaily = await tick(T0 + 24 * HOUR - MIN);
  const daily = await tick(T0 + 24 * HOUR + MIN);
  const ticks = { startup, steady, hourly, arrival, beforeDaily, daily };
  for (const [name, counts] of Object.entries(ticks)) {
    console.log(`site=imsg-bridge-reconcile tick=${name} calls=${counts.calls} conversations=${counts.conversations} messages=${counts.messages}`);
  }
  expect(ticks).toEqual({
    startup: { calls: 7, conversations: CHATS, messages: 41 },
    steady: { calls: 0, conversations: 0, messages: 0 },
    hourly: { calls: 0, conversations: 0, messages: 0 },
    // The arrival changes its chat's row; the message posts once, from the ROWID catch-up, not again from the 24-hour rescan.
    arrival: { calls: 2, conversations: 1, messages: 1 },
    beforeDaily: { calls: 0, conversations: 0, messages: 0 },
    // The full re-post: every chat, and every message still inside reconcile's 24-hour window.
    daily: { calls: 7, conversations: CHATS, messages: 1 },
  });
});
