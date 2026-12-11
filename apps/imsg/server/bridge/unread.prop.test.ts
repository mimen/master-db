import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import fc from "fast-check";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeBlueBubbles } from "../bluebubbles-fake";
import { OverlayDb } from "../db";
import { FakeIngest } from "./fake-ingest";
import { MessageWriter } from "./live";
import { appleDateToMs, UnreadMirror } from "./unread";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);
const BASE_SEC = 812_000_000;

type SimMessage = {
  chat: string;
  offsetSec: number;
  nanoseconds: boolean;
  isFromMe: boolean;
  isRead: boolean;
  associatedMessageType: number;
  itemType: number;
  groupActionType: number;
  dateRetracted: number;
};

/** Pure reference oracle for chat.db unread state (historical fix 33d63b73). */
function expectedUnread(rows: readonly SimMessage[]) {
  const rawDate = (m: SimMessage) => (m.nanoseconds ? (BASE_SEC + m.offsetSec) * 1e9 : BASE_SEC + m.offsetSec);
  const seenWatermark = new Map<string, number>();
  for (const m of rows) {
    if (m.isFromMe || m.isRead) {
      const d = rawDate(m);
      const prev = seenWatermark.get(m.chat);
      if (prev === undefined || d > prev) seenWatermark.set(m.chat, d);
    }
  }
  const byChat = new Map<string, { count: number; first: number }>();
  for (const m of rows) {
    if (m.isFromMe || m.isRead) continue;
    if (m.associatedMessageType !== 0 || m.itemType !== 0 || m.groupActionType !== 0 || m.dateRetracted !== 0) continue;
    const d = rawDate(m);
    const watermark = seenWatermark.get(m.chat) ?? 0;
    if (d <= watermark) continue;
    const cur = byChat.get(m.chat);
    if (!cur) byChat.set(m.chat, { count: 1, first: d });
    else byChat.set(m.chat, { count: cur.count + 1, first: Math.min(cur.first, d) });
  }
  return [...byChat.entries()]
    .map(([chatGuid, { count, first }]) => ({ chatGuid, count, firstAt: appleDateToMs(first) }))
    .sort((a, b) => a.chatGuid.localeCompare(b.chatGuid));
}

async function buildChatDb(rows: readonly SimMessage[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "comma-unread-prop-"));
  dirs.push(dir);
  const path = join(dir, "chat.db");
  const db = new Database(path);
  db.exec(`CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    CREATE TABLE message (ROWID INTEGER PRIMARY KEY, date INTEGER, is_from_me INTEGER, is_read INTEGER,
      associated_message_type INTEGER, item_type INTEGER, group_action_type INTEGER, date_retracted INTEGER);`);
  const chats = new Map<string, number>();
  for (const m of rows) {
    if (!chats.has(m.chat)) {
      chats.set(m.chat, chats.size + 1);
      db.run("INSERT INTO chat VALUES (?, ?)", [chats.size, m.chat]);
    }
    const rawDate = m.nanoseconds ? (BASE_SEC + m.offsetSec) * 1e9 : BASE_SEC + m.offsetSec;
    const { lastInsertRowid } = db.run(
      "INSERT INTO message (date, is_from_me, is_read, associated_message_type, item_type, group_action_type, date_retracted) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [rawDate, Number(m.isFromMe), Number(m.isRead), m.associatedMessageType, m.itemType, m.groupActionType, m.dateRetracted],
    );
    db.run("INSERT INTO chat_message_join VALUES (?, ?)", [chats.get(m.chat)!, Number(lastInsertRowid)]);
  }
  db.close();
  return path;
}

const simMessageArb = (nanoseconds: boolean): fc.Arbitrary<SimMessage> =>
  fc.record({
    chat: fc.constantFrom("iMessage;-;+15550001111", "iMessage;-;+15550002222", "SMS;-;+15550003333"),
    offsetSec: fc.integer({ min: 1, max: 12 }),
    nanoseconds: fc.constant(nanoseconds),
    isFromMe: fc.boolean(),
    isRead: fc.boolean(),
    associatedMessageType: fc.constantFrom(0, 0, 0, 2000, 3000),
    itemType: fc.constantFrom(0, 0, 0, 1),
    groupActionType: fc.constantFrom(0, 0, 0, 1),
    dateRetracted: fc.constantFrom(0, 0, 0, 1),
  });

describe("UnreadMirror property tests and bug history", () => {
  // Bug history: 33d63b73 — mirror unread counts from chat.db using per-chat max(read|fromMe) watermark.
  test("[33d63b73] SQL unread mirror matches pure reference oracle, never emits negative/zero counts, and settles on newer read/reply", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.array(fc.integer({ min: 0, max: 1 }), { minLength: 0, maxLength: 0 }).chain(() => fc.boolean()),
        async (nanoseconds, settleWithFromMe) => {
          await fc.assert(
            fc.asyncProperty(
              fc.array(simMessageArb(nanoseconds), { minLength: 0, maxLength: 24 }),
              async (rows) => {
                const path = await buildChatDb(rows);
                const ingest = new FakeIngest();
                const bb = new FakeBlueBubbles({ chats: [] });
                const mirror = new UnreadMirror(new MessageWriter({ bb, db: new OverlayDb(":memory:"), ingest }), { chatDbPath: path });
                try {
                  await mirror.flush();
                  const posted = (ingest.calls.filter((c) => c.kind === "unread").at(-1)!.body as {
                    chats: { chatGuid: string; count: number; firstAt: number }[];
                  }).chats.toSorted((a, b) => a.chatGuid.localeCompare(b.chatGuid));
                  const oracle = expectedUnread(rows);
                  expect(posted).toEqual(oracle);

                  // Invariants: counts are strictly positive integers, never negative, bounded by chat size.
                  for (const entry of posted) {
                    expect(Number.isInteger(entry.count)).toBe(true);
                    expect(entry.count).toBeGreaterThanOrEqual(1);
                    const chatCount = rows.filter((r) => r.chat === entry.chatGuid && !r.isFromMe).length;
                    expect(entry.count).toBeLessThanOrEqual(chatCount);
                  }

                  // Settle monotonicity: appending a newer read or sent message settles that chat to 0 unread.
                  if (posted.length > 0) {
                    const target = posted[0]!.chatGuid;
                    const maxOffset = Math.max(...rows.map((r) => r.offsetSec), 0);
                    const settledRows: SimMessage[] = [
                      ...rows,
                      {
                        chat: target,
                        offsetSec: maxOffset + 1,
                        nanoseconds,
                        isFromMe: settleWithFromMe,
                        isRead: !settleWithFromMe,
                        associatedMessageType: 0,
                        itemType: 0,
                        groupActionType: 0,
                        dateRetracted: 0,
                      },
                    ];
                    const path2 = await buildChatDb(settledRows);
                    const ingest2 = new FakeIngest();
                    const mirror2 = new UnreadMirror(
                      new MessageWriter({ bb: new FakeBlueBubbles({ chats: [] }), db: new OverlayDb(":memory:"), ingest: ingest2 }),
                      { chatDbPath: path2 },
                    );
                    try {
                      await mirror2.flush();
                      const after = (ingest2.calls.filter((c) => c.kind === "unread").at(-1)!.body as {
                        chats: { chatGuid: string; count: number; firstAt: number }[];
                      }).chats;
                      expect(after.find((c) => c.chatGuid === target)).toBeUndefined();
                    } finally {
                      mirror2.stop();
                    }
                  }
                } finally {
                  mirror.stop();
                }
              },
            ),
            { numRuns: 18 },
          );
        },
      ),
      { numRuns: 4 },
    );
  });

  test("appleDateToMs handles seconds, nanoseconds, and the exact 1e12 boundary monotonically", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000_000_000 }),
        fc.integer({ min: 1_000_000_000_001, max: 2_000_000_000_000_000 }),
        (secDate, nsDate) => {
          expect(appleDateToMs(secDate)).toBe(APPLE_EPOCH_MS + secDate * 1000);
          expect(appleDateToMs(nsDate)).toBe(APPLE_EPOCH_MS + Math.round(nsDate / 1e6));
        },
      ),
      { numRuns: 100 },
    );
    // Exact boundary: 1e12 is treated as seconds (date > 1e12 is false), 1e12 + 1 as nanoseconds.
    expect(appleDateToMs(1e12)).toBe(APPLE_EPOCH_MS + 1e12 * 1000);
    expect(appleDateToMs(1e12 + 1)).toBe(APPLE_EPOCH_MS + Math.round((1e12 + 1) / 1e6));
  });

  test("event subscription refreshes only on new-message, updated-message, and chat-read-status-changed", async () => {
    const path = await buildChatDb([
      { chat: "A", offsetSec: 1, nanoseconds: true, isFromMe: false, isRead: false, associatedMessageType: 0, itemType: 0, groupActionType: 0, dateRetracted: 0 },
    ]);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<
          | { kind: "new-message"; message: { guid: string } }
          | { kind: "updated-message"; message: { guid: string } }
          | { kind: "chat-read-status-changed" }
          | { kind: "group-changed" }
          | { kind: "stream-connected" }
          | { kind: "typing"; chatGuid: string; display: boolean }
        >(
          { kind: "new-message", message: { guid: "m1" } },
          { kind: "updated-message", message: { guid: "m1" } },
          { kind: "chat-read-status-changed" },
          { kind: "group-changed" },
          { kind: "stream-connected" },
          { kind: "typing", chatGuid: "A", display: true },
        ),
        async (event) => {
          const ingest = new FakeIngest();
          const bb = new FakeBlueBubbles({ chats: [] });
          const mirror = new UnreadMirror(new MessageWriter({ bb, db: new OverlayDb(":memory:"), ingest }), { chatDbPath: path });
          try {
            await mirror.flush();
            const before = ingest.calls.filter((c) => c.kind === "unread").length;
            expect(mirror.pending).toBe(0);
            bb.emit(event);
            const shouldRefresh =
              event.kind === "new-message" ||
              event.kind === "updated-message" ||
              event.kind === "chat-read-status-changed";
            expect(mirror.pending).toBe(shouldRefresh ? 1 : 0);
            await mirror.flush();
            const after = ingest.calls.filter((c) => c.kind === "unread").length;
            expect(after - before).toBe(shouldRefresh ? 1 : 0);
          } finally {
            mirror.stop();
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});
