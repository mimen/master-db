import { createHash } from "node:crypto";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ALLOWED_EMAIL } from "../_lib/authed";
import { countReads, report } from "../readCounter.vitest";
import { readTest, seedIdentityGraph, seedInbox } from "../readFixture.vitest";

import { messageKey } from "./reactions";

// Production: 7,825 calls/day, 15.2 MB/day, 1,943 B per call (usage API 2026-12-01..07). Calls arrive over HTTP, from
// hub's iMessage intake (hub intake/imessage/collect.ts), which on each run asks every conversation active in the last
// day for the messages after its cursor, `after: cursor - 1`, with a Convex Auth session, so assertAllowed reads the
// users row. Uncached calls read 2, 5, 6 or 7 documents (convex logs 2026-12-08, n=104, mean 3.7). The metric is
// one steady-state intake pass: every conversation of the last day, nothing new since the cursor.
const CEILING = 172;
// The pass's windows as hub decodes them, ids and creation times aside, on the baseline build (harness v1 of this site).
const RESULT_SHA256 = "9bb461e87144cb0b72e816ec20ae093f518667de0f35c54b19d54e883eb953a3";

const DAY = 86_400_000;

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: Date.UTC(2026, 11, 7, 12) }));
afterEach(() => vi.useRealTimers());

test("messageWindow billed reads for one steady-state hub intake pass", async () => {
  const t = readTest();
  const { userId, calls } = await t.run(async (ctx) => {
    await seedIdentityGraph(ctx);
    const { accountId } = await seedInbox(ctx);
    const userId = await ctx.db.insert("users", { email: ALLOWED_EMAIL });
    const conversations = await ctx.db.query("comma_conversations").withIndex("by_unlisted_lastMessageAt", (q) => q.eq("unlisted", undefined))
      .order("desc").collect();
    const since = conversations[0]!.lastMessageAt - DAY;
    const calls: { conversationId: Id<"comma_conversations">; after: number }[] = [];
    for (const [i, conversation] of conversations.filter((c) => c.lastMessageAt >= since).entries()) {
      let last = conversation.lastMessage!;
      calls.push({ conversationId: conversation._id, after: last.dateCreated - 1 });
      // seedInbox's newest conversations are all unread; production's last day ends on Milad's message in about half.
      if (i % 2 === 1) {
        last = { ...last, isFromMe: true };
        const { _id, _creationTime, sender: _sender, ...row } = (await ctx.db.query("comma_messages")
          .withIndex("by_conversation_date", (q) => q.eq("conversationId", conversation._id)).unique())!;
        await ctx.db.replace(_id, { ...row, isFromMe: true });
        await ctx.db.patch(conversation._id, { lastMessage: last });
      }
      // One in three last messages got a tapback, which ingest stores as a reaction row only.
      if (i % 3 !== 0) continue;
      const fromMe = !last.isFromMe;
      const peer = conversation.participants[0]!.address;
      await ctx.db.insert("comma_reactions", {
        platform: "imessage", conversationId: conversation._id, targetKey: messageKey("imessage", accountId, last.guid), key: "love",
        isFromMe: fromMe, at: last.dateCreated + 5_000, removed: false, ...(fromMe ? {} : { senderAddress: peer }),
      });
    }
    return { userId, calls };
  });
  const as = t.withIdentity({ subject: `${userId}|session` });
  const run = await countReads(() => Promise.all(calls.map((args) => as.query(api.comma.history.messageWindow, args))));
  const windows = run.result.map((rows) => rows.map(({ _id, _creationTime, conversationId: _c, accountId: _a, ...row }) => row));
  report("comma/history:messageWindow", { rows: calls.length, errors: run.errors, work: windows.flat().length,
    queries: run.queries, examined: run.examined, gets: run.gets, bytes: run.examinedBytes + run.getBytes, docs: run.docs });
  expect(windows.every((rows) => rows.length === 1)).toBe(true);
  expect(run.writes + run.patches + run.system).toBe(0);
  expect(run.errors).toBe(0);
  expect(createHash("sha256").update(JSON.stringify(windows)).digest("hex")).toBe(RESULT_SHA256);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 120_000);
