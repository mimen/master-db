import { createHash } from "node:crypto";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { ALLOWED_EMAIL } from "../_lib/authed";
import { countReads, report } from "../readCounter.vitest";
import { email, readTest, rng, seedIdentityGraph, seedInbox } from "../readFixture.vitest";

// Production: 35.7 calls/day, 18.2 MB/day, 509 KB per call (usage API 2026-12-01..07); no call in convex logs on
// 2026-12-08, so documents per call are unmeasured. The Messages sidebar's deep search fires a pair per settled query,
// every platform but Gmail and Gmail alone (use-conversation-search.ts). The metric is that pair for one word that
// appears in a few dozen chats and a few hundred emails.
const CEILING = 408;
// Both result lists as the client sees them, ids and creation times aside, on the baseline build (harness v2 of this site).
const RESULT_SHA256 = "3f466e439aa633f087891bd2100a79792f8c1503014a7da3ccd1898c1c71362c";

const NOW = Date.UTC(2026, 11, 7, 12);
const SELF = "me@example.test";
const WORD = "dinner";
/** Matching chat messages and emails, written interleaved: one chat message after every GMAIL_PER_CHAT emails. */
const CHAT_HITS = 80;
const GMAIL_PER_CHAT = 3;
/** About 4 KB, so a walked email bills what production's 509 KB per call implies. */
const BODY = `Synthetic body about the ${WORD} plans and the venue. `.repeat(80);

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW }));
afterEach(() => vi.useRealTimers());

test("searchMessages billed reads for the Messages sidebar's deep search pair", async () => {
  const base = readTest();
  const random = rng(11);
  const { imessage, conversations } = await base.run(async (ctx) => {
    await seedIdentityGraph(ctx);
    const { accountId } = await seedInbox(ctx);
    const conversations = await ctx.db.query("comma_conversations").withIndex("by_unlisted_lastMessageAt", (q) => q.eq("unlisted", undefined))
      .order("desc").take(400);
    return { imessage: accountId, conversations: conversations.map((c) => ({ id: c._id, chatGuid: c.primaryChatGuid!, handles: c.participants.map((p) => p.address) })) };
  });
  const gmail = await base.run((ctx) => ctx.db.insert("comma_accounts", {
    platform: "gmail", externalId: SELF, label: SELF, selfHandles: [SELF], health: "ok", createdAt: 1,
  }));
  for (let chat = 0; chat < CHAT_HITS; chat++) {
    for (let g = 0; g < GMAIL_PER_CHAT; g++) {
      const i = chat * GMAIL_PER_CHAT + g;
      const threadId = `thread-${i}`;
      const from = email((i * 7) % 1_700);
      await base.mutation(internal.comma.gmailSync.ingestThread, { accountId: gmail, threadId, quiet: true, historyId: String(100 + i), messages: [{
        id: `${threadId}-0`, threadId, internalDate: NOW - (1_000 - i) * 3_600_000, labelIds: ["INBOX"],
        from: { address: from, name: `Sender ${i}` }, to: [{ address: SELF, name: null }], cc: [],
        subject: `Subject ${i}`, snippet: "synthetic", bulk: false, text: BODY, model: {},
      }] });
    }
    const conversation = conversations[Math.floor(random() * conversations.length)]!;
    const isFromMe = random() < 0.4;
    await base.run((ctx) => ctx.db.insert("comma_messages", {
      platform: "imessage", accountId: imessage, conversationId: conversation.id, guid: `hit-${chat}`, dateCreated: NOW - (1_000 - chat) * 3_600_000,
      isFromMe, text: `are we still on for ${WORD} at ${chat % 12 + 1}?`, edited: false, retracted: false, isGroupEvent: false, mentions: [],
      attachmentGuids: [], sourceVersion: 1, imessage: { chatGuid: conversation.chatGuid, service: "iMessage", error: 0, isAssociatedMessage: false },
      ...(isFromMe ? {} : { sender: { address: conversation.handles[chat % conversation.handles.length]!, name: null } }),
    }));
  }

  // Harness v2. The daily beeper-identity-resolve cron gives every unowned identity cluster a person, so a sender
  // first seen over a day ago is linked; v1 left the new senders' gmail identities unlinked.
  const unlinked = await base.run((ctx) => ctx.db.query("identities").withIndex("by_unresolved", (q) => q.eq("person_id", undefined))
    .filter((q) => q.eq(q.field("source"), "gmail")).collect());
  for (const identity of unlinked) await base.mutation(internal.identity.internal.assignCluster, { identityIds: [identity._id] });

  const t = base.withIdentity({ email: ALLOWED_EMAIL });
  const run = await countReads(() => Promise.all([
    t.query(api.comma.queries.searchMessages, { query: WORD, exceptPlatform: "gmail" }),
    t.query(api.comma.queries.searchMessages, { query: WORD, platform: "gmail" }),
  ]));
  const [chats, mail] = run.result.map((rows) => rows.map(({ _id, _creationTime, conversationId: _c, accountId: _a, ...row }) => row));
  report("comma/queries:searchMessages", { rows: CHAT_HITS * (GMAIL_PER_CHAT + 1), errors: run.errors, work: chats!.length + mail!.length,
    queries: run.queries, examined: run.examined, gets: run.gets, bytes: run.examinedBytes + run.getBytes, docs: run.docs });
  expect(chats).toHaveLength(50);
  expect(mail).toHaveLength(50);
  expect(chats!.every((row) => row.platform === "imessage")).toBe(true);
  expect(mail!.every((row) => row.platform === "gmail")).toBe(true);
  expect(run.writes + run.patches + run.system).toBe(0);
  expect(run.errors).toBe(0);
  expect(createHash("sha256").update(JSON.stringify([chats, mail])).digest("hex")).toBe(RESULT_SHA256);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 300_000);
