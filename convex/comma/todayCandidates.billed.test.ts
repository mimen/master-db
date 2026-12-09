import { createHash } from "node:crypto";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import { countReads, report } from "../readCounter.vitest";
import { readTest, SCALE, seedIdentityGraph, seedInbox } from "../readFixture.vitest";

// Production: 76 calls/day, 13.1 MB/day, about 172 KB per call (usage API 2026-12-01..07). The Today build pages
// every conversation 100 at a time (apps/imsg/server/today/build.ts); the metric is one whole pass, every page summed.
const CEILING = 3_364;
// Every page's candidates, on the baseline build (harness v1 of this site, 4779460f).
const RESULT_SHA256 = "6ee55bf3f8a475499928d445c2374b666bbf2078e8d24e29bd63b8b4679d6f6b";

const SETTLED_AFTER = 150;

// Shortly after the inbox's newest message, so the waiting window holds some of it.
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: 1_765_000_000_000 + 3_600_000 }));
afterEach(() => vi.useRealTimers());

test("todayCandidates billed reads for one Today pass over a production-size inbox", async () => {
  const t = readTest();
  await t.run(async (ctx) => {
    await seedIdentityGraph(ctx);
    await seedInbox(ctx);
    // Milad settles what he has dealt with: past the newest SETTLED_AFTER, six in seven conversations are dismissed.
    const conversations = await ctx.db.query("comma_conversations").withIndex("by_lastMessageAt").order("desc").collect();
    for (const [rank, conversation] of conversations.entries()) {
      if (rank < SETTLED_AFTER || rank % 7 === 0) continue;
      const guid = conversation.lastMessage!.guid;
      const state = await ctx.db.query("comma_conversation_state").withIndex("by_conversationId", (q) => q.eq("conversationId", conversation._id)).unique();
      if (state) await ctx.db.patch(state._id, { dismissedUnrespondedGuid: guid, dismissedWaitingGuid: guid });
      else await ctx.db.insert("comma_conversation_state", { conversationId: conversation._id, mutedUnresponded: false, markedUnread: false,
        pinned: false, readAt: 0, updatedAt: 0, dismissedUnrespondedGuid: guid, dismissedWaitingGuid: guid });
    }
  });
  const page = (cursor: string | null) => countReads(() => t.mutation(internal.comma.today.todayCandidates, { cursor, numItems: 100 }));
  const pages: Awaited<ReturnType<typeof page>>[] = [];
  let cursor: string | null = null;
  for (;;) {
    const run = await page(cursor);
    pages.push(run);
    if (run.result.isDone) break;
    cursor = run.result.continueCursor;
  }
  const sum = (key: "docs" | "examined" | "gets" | "patches" | "writes" | "errors") => pages.reduce((total, run) => total + run[key], 0);
  const candidates = pages.flatMap((run) => run.result.page);
  report("comma/today:todayCandidates", { rows: SCALE.imessageConversations, errors: sum("errors"), work: candidates.length, pages: pages.length,
    perCall: Math.round(sum("docs") / pages.length), bytesPerCall: Math.round(pages.reduce((total, run) => total + run.examinedBytes + run.getBytes, 0) / pages.length),
    first: pages[0]!.docs, examined: sum("examined"), gets: sum("gets"), docs: sum("docs") });
  expect(pages).toHaveLength(13);
  expect(candidates.filter((candidate) => candidate.state === "waiting").length).toBeGreaterThan(0);
  expect(sum("patches") + sum("writes")).toBe(0);
  expect(sum("errors")).toBe(0);
  expect(createHash("sha256").update(JSON.stringify(candidates.map(({ conversationId: _, ...candidate }) => candidate))).digest("hex")).toBe(RESULT_SHA256);
  expect(sum("docs")).toBeLessThanOrEqual(CEILING);
}, 300_000);
