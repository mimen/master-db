import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import { countReads, report } from "../readCounter.vitest";
import { email, readTest } from "../readFixture.vitest";

// Production: 47,073 calls/day, 320 MB/day, 6 documents per call at the median, min 6, max 12, mean 6.2 (convex logs,
// n=624, 2026-12-01..07). History sync re-reads every thread whose history moved, so the steady-state call is a thread
// Comma holds, one message, no new mail, under a newer historyId: the account, the thread, its patch, and one scan of
// the thread's messages that both finds the held ones and retracts the absent ones.
const BOOKMARK_CEILING = 4;
// These two change what a screen shows, so each adds its change-log counter: one read and one patch (changeLog.ts).
const CEILING = 4 + 2;
// The same thread gaining one message, the calls above the median.
const NEW_MESSAGE_CEILING = 13 + 2;

const NOW = Date.UTC(2026, 11, 7, 12);
const SELF = "me@example.test";
const THREAD = "thread-1";
const OTHER_THREADS = 20;

// Bytes read: every examined row, get, and patched document. At 47,073 calls a day the size of each document matters too.
const billedBytes = (run: { examinedBytes: number; getBytes: number; patchBytes: number }) => run.examinedBytes + run.getBytes + run.patchBytes;

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW }));
afterEach(() => vi.useRealTimers());

const message = (id: string, threadId: string, from: number, labelIds: string[], internalDate: number) => ({
  id, threadId, internalDate, labelIds, from: { address: email(from), name: `Sender ${from}` }, to: [{ address: SELF, name: null }], cc: [],
  subject: `Subject ${threadId}`, snippet: "synthetic", bulk: false, text: `Synthetic body ${id} `.repeat(20), model: {},
});

test("ingestThread billed reads on a held thread re-read with no new messages", async () => {
  const t = readTest();
  const accountId = await t.run((ctx) => ctx.db.insert("comma_accounts", {
    platform: "gmail", externalId: SELF, label: SELF, selfHandles: [SELF], health: "ok", createdAt: 1,
  }));
  const ingest = (threadId: string, messages: ReturnType<typeof message>[], historyId: string) =>
    t.mutation(internal.comma.gmailSync.ingestThread, { accountId, threadId, messages, quiet: false, historyId });
  for (let i = 0; i < OTHER_THREADS; i++) {
    const threadId = `other-${i}`;
    await ingest(threadId, Array.from({ length: 1 + (i % 4) }, (_, m) => message(`${threadId}-${m}`, threadId, i, ["INBOX"], NOW - 86_400_000 + m)), "90");
  }
  const first = message("m-1", THREAD, 1, ["INBOX", "UNREAD"], NOW - 3_600_000);
  expect(await ingest(THREAD, [first], "100")).toEqual({ written: 1, skipped: 0 });

  const count = (messages: ReturnType<typeof message>[], historyId: string) =>
    countReads(() => ingest(THREAD, messages, historyId));
  const stored = () => t.run(async (ctx) => {
    const conversation = (await ctx.db.query("comma_conversations").collect()).find((row) => row.gmail?.threadId === THREAD)!;
    const messages = await ctx.db.query("comma_messages").withIndex("by_conversation_date", (q) => q.eq("conversationId", conversation._id)).collect();
    return { conversation, messages, events: await ctx.db.query("comma_triage_events").collect(), state: await ctx.db.query("comma_conversation_state").collect() };
  });
  const held = await stored();
  // Read in Gmail: the label moves, the history id advances, the message is the one Comma holds.
  const reread = await count([{ ...first, labelIds: ["INBOX"] }], "105");
  // The label moved, so devices hear about it.
  const lines = () => t.run(async (ctx) => (await ctx.db.query("comma_copy_log").collect()).length);
  const told = await lines();
  const { unread: _, ...readGmail } = held.conversation.gmail!;
  expect(await stored()).toEqual({ ...held, conversation: { ...held.conversation, gmail: { ...readGmail, historyId: "105" } } });
  // The steady state: only Gmail's bookmark moved. No device is told, and it costs what it did before the change log.
  const bookmark = await count([{ ...first, labelIds: ["INBOX"] }], "106");
  expect((await stored()).conversation.gmail?.historyId).toBe("106");
  expect(await lines()).toBe(told);
  expect(bookmark.docs).toBeLessThanOrEqual(BOOKMARK_CEILING);
  expect(bookmark.writes + bookmark.system).toBe(0);
  const grown = await count([{ ...first, labelIds: ["INBOX"] }, message("m-2", THREAD, 1, ["INBOX", "UNREAD"], NOW - 60_000)], "110");
  const after = await stored();
  expect(after.messages.map((row) => row.guid)).toEqual(["m-1", "m-2"]);
  expect(after.conversation.lastMessage?.guid).toBe("m-2");
  expect(after.conversation.gmail).toEqual({ ...readGmail, unread: 1, historyId: "110" });
  report("comma/gmailSync:ingestThread", { rows: OTHER_THREADS + 1, errors: reread.errors + grown.errors, work: reread.result.written + reread.result.skipped,
    newMessageDocs: grown.docs, newMessageBytes: billedBytes(grown), examined: reread.examined, gets: reread.gets, patches: reread.patches, writes: reread.writes,
    system: reread.system, bytes: billedBytes(reread), docs: reread.docs });
  expect(reread.result).toEqual({ written: 0, skipped: 1 });
  // The label moved, so devices hear about the thread: one change-log line and its counter (changeLog.ts).
  expect(reread.writes).toBeLessThanOrEqual(2);
  expect(reread.system).toBe(0);
  expect(grown.result).toEqual({ written: 1, skipped: 1 });
  expect(reread.errors + grown.errors).toBe(0);
  expect(reread.docs).toBeLessThanOrEqual(CEILING);
  expect(grown.docs).toBeLessThanOrEqual(NEW_MESSAGE_CEILING);
}, 30_000);
