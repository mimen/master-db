import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { countReads, report } from "../readCounter.vitest";
import { phone, readTest, rng, SELF } from "../readFixture.vitest";

// Production: 954 calls/day, 53.6 MB/day, 41 to 42 documents per call (convex logs, n=10, 2026-12-01..07). Reconcile
// runs every 2 minutes and re-posts every message of the last 24 hours (apps/imsg/server/bridge/reconcile.ts), each
// with the sourceVersion the bridge already sent, so the steady-state call is one batch of about 41 stored messages.
const CEILING = 42;

const NOW = Date.UTC(2026, 11, 7, 12);
const HOUR = 3_600_000;
/** The last 24 hours of the account: plain messages, and tapbacks the bridge posts as rows. */
const PLAIN = 37;
const TAPBACKS = 4;
const CONVERSATIONS = 8;

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW }));
afterEach(() => vi.useRealTimers());

test("upsertMessages billed reads on a reconcile re-post of the last 24 hours", async () => {
  const t = readTest();
  const random = rng(7);
  const { accountId, conversations } = await t.run(async (ctx) => {
    const accountId = await ctx.db.insert("comma_accounts", {
      platform: "imessage", externalId: "local", label: "iMessage", selfHandles: [SELF], health: "ok", createdAt: 1,
    });
    const conversations: { id: Id<"comma_conversations">; chatGuid: string; handles: string[] }[] = [];
    for (let c = 0; c < CONVERSATIONS; c++) {
      const isGroup = c % 4 === 3;
      const handles = isGroup ? [phone(c), phone(c + 100), phone(c + 200)] : [phone(c)];
      const chatGuid = isGroup ? `iMessage;+;chat${c}` : `iMessage;-;${handles[0]}`;
      const id = await ctx.db.insert("comma_conversations", {
        platform: "imessage", accountId, conversationKey: isGroup ? `g:group-${c}` : `dm:${handles[0]}`, primaryChatGuid: chatGuid,
        chatGuids: [chatGuid], displayName: isGroup ? "" : handles[0]!, rawDisplayName: "", kind: isGroup ? "group" : "dm", isGroup,
        participants: handles.map((address) => ({ address, name: null })), lastMessageAt: 0, isSpam: false, hasGroupPhoto: false, updatedAt: 0,
      });
      await ctx.db.insert("comma_chat_aliases", { platform: "imessage", accountId, chatGuid, conversationId: id, service: "iMessage" });
      conversations.push({ id, chatGuid, handles });
    }
    return { accountId, conversations };
  });

  const rows = Array.from({ length: PLAIN + TAPBACKS }, (_, i) => {
    const conversation = conversations[i % CONVERSATIONS]!;
    const isFromMe = random() < 0.4;
    const tapbackOf = i >= PLAIN ? i - PLAIN : null;
    return {
      guid: `msg-${i}`, conversationId: conversation.id, dateCreated: NOW - 24 * HOUR + Math.floor((i + 1) * (23 * HOUR) / (PLAIN + TAPBACKS)),
      isFromMe, text: tapbackOf === null ? `synthetic ${i}` : "", edited: false, retracted: false, isGroupEvent: false, mentions: [],
      attachmentGuids: [], sourceVersion: (10_000 + i) * 1000 + 1,
      ...(isFromMe ? {} : { sender: { address: conversation.handles[i % conversation.handles.length]!, name: null } }),
      imessage: {
        chatGuid: conversation.chatGuid, service: "iMessage" as const, error: 0, isAssociatedMessage: tapbackOf !== null,
        ...(tapbackOf === null ? {} : { tapback: { targetGuid: `msg-${tapbackOf}`, reaction: "love", remove: false } }),
      },
    };
  });
  const post = () => t.mutation(internal.comma.internal.upsertMessages, { platform: "imessage", accountId, messages: rows });
  expect(await post()).toEqual({ written: PLAIN + TAPBACKS, skipped: 0 });

  const run = await countReads(post);
  report("comma/internal:upsertMessages", { rows: rows.length, errors: run.errors, work: run.result.written + run.result.skipped,
    plain: PLAIN, tapbacks: TAPBACKS, examined: run.examined, gets: run.gets, patches: run.patches, writes: run.writes, system: run.system, docs: run.docs });
  expect(run.result).toEqual({ written: 0, skipped: PLAIN + TAPBACKS });
  expect(run.writes + run.patches + run.system).toBe(0);
  expect(run.errors).toBe(0);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 30_000);
