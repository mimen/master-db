import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { countReads, report } from "../readCounter.vitest";
import { readTest, SCALE, seedInbox } from "../readFixture.vitest";

// Production: 206 calls/day, 31.4 MB/day, about 153 KB per call (usage API 2026-12-01..07). The bridge posts only
// changed chats, in batches of 200, except for an hourly full re-post of every chat (apps/imsg/server/bridge/live.ts);
// with about 1,200 chats that is 6 calls an hour, most of the volume. The steady-state call is one such batch of 200
// conversations Convex already holds unchanged.
const CEILING = 422;
const BATCH = 200;

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 7, 12) }));
afterEach(() => vi.useRealTimers());

test("upsertConversations billed reads for the bridge's hourly re-post of 200 held chats", async () => {
  // The bridge posts a preview without the sender address the stored one carries.
  const posted = ({ senderAddress: _stored, ...preview }: NonNullable<Doc<"comma_conversations">["lastMessage"]>) => preview;
  const t = readTest();
  const { accountId } = await t.run((ctx) => seedInbox(ctx));
  const inputs = await t.run(async (ctx) => (await ctx.db.query("comma_conversations").withIndex("by_lastMessageAt").order("desc").take(BATCH))
    .map((row) => ({
      conversationKey: row.conversationKey, chats: (row.chatGuids ?? []).map((chatGuid, i) => ({ chatGuid, lastMessageAt: row.lastMessageAt - i })),
      displayName: row.displayName, rawDisplayName: row.rawDisplayName, isGroup: row.isGroup, participants: row.participants,
      isSpam: row.isSpam, hasGroupPhoto: row.hasGroupPhoto ?? false, lastMessage: row.lastMessage && posted(row.lastMessage), lastMessageAt: row.lastMessageAt,
    })));
  const post = () => t.mutation(internal.comma.internal.upsertConversations, { platform: "imessage", accountId, conversations: inputs });
  const snapshot = () => t.run(async (ctx) => ({
    conversations: await ctx.db.query("comma_conversations").collect(), aliases: await ctx.db.query("comma_chat_aliases").collect(),
  }));
  await post(); // the previous hour's post
  const held = await snapshot();
  const run = await countReads(post);
  expect(await snapshot()).toEqual(held);
  report("comma/internal:upsertConversations", { rows: SCALE.imessageConversations, chats: Object.keys(run.result).length, errors: run.errors,
    work: Object.keys(run.result).length, examined: run.examined, gets: run.gets, patches: run.patches, writes: run.writes, bytes: run.examinedBytes + run.getBytes, docs: run.docs });
  expect(Object.keys(run.result)).toHaveLength(inputs.reduce((total, input) => total + input.chats.length, 0));
  expect(run.patches + run.writes).toBe(0);
  expect(run.errors).toBe(0);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 120_000);
