import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { countReads, report } from "../readCounter.vitest";
import { readTest } from "../readFixture.vitest";

// Production: 96 calls/day (the 15-minute Slack backstop cron), 18.8 MB/day, about 196 KB per call (usage API
// 2026-12-01..07), so about 190 documents at roughly 1 KB per conversation: every platform's conversations active in the
// last 7 days. The fixture has 200 active (120 iMessage, 40 Gmail, 40 Slack) and 300 older ones.
const CEILING = 33;

const NOW = Date.UTC(2026, 11, 7, 12);
const DAY = 86_400_000;

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: NOW }));
afterEach(() => vi.useRealTimers());

type Platform = "imessage" | "gmail" | "slack";

test("backstopTargets billed reads with a week of mixed-platform activity", async () => {
  const t = readTest();
  const { slackAccount } = await t.run(async (ctx) => {
    const account = (platform: Platform, externalId: string, sealed: boolean) => ctx.db.insert("comma_accounts", {
      platform, externalId, label: externalId, selfHandles: [], health: "ok", createdAt: 1,
      ...(sealed ? { credentials: { keyVersion: 1, iv: "iv", ciphertext: "sealed" } } : {}),
    });
    const accounts: Record<Platform, Id<"comma_accounts">> = {
      imessage: await account("imessage", "local", false), gmail: await account("gmail", "me@example.test", true), slack: await account("slack", "T0001", true),
    };
    await account("slack", "T0002", false);
    await ctx.db.insert("comma_sync_state", { accountId: accounts.slack, key: "slack:backstop", lastReconcileAt: NOW - 15 * 60_000, updatedAt: NOW - 15 * 60_000 });
    for (let c = 0; c < 500; c++) {
      const active = c < 200;
      const platform: Platform = c % 5 === 1 ? "gmail" : c % 5 === 3 ? "slack" : "imessage";
      const lastMessageAt = active ? NOW - Math.floor((c + 1) * (7 * DAY - 60_000) / 200) : NOW - 8 * DAY - c * 3_600_000;
      const kind = platform === "gmail" ? "emailThread" : platform === "slack" ? (["dm", "channel", "thread", "group"] as const)[c % 4] : "dm";
      await ctx.db.insert("comma_conversations", {
        platform, accountId: accounts[platform], conversationKey: `${platform}:${c}`, displayName: `Conversation ${c}`, rawDisplayName: "",
        kind, isGroup: kind !== "dm", participants: [{ address: `h${c}`, name: null }], isSpam: false, hasGroupPhoto: false,
        lastMessage: { guid: `m-${c}`, text: "synthetic", dateCreated: lastMessageAt, isFromMe: false, senderName: null, senderAddress: null, hasAttachments: false },
        lastMessageAt, updatedAt: lastMessageAt,
        ...(platform === "slack" ? { slack: { channel: `C${c}`, ...(kind === "thread" ? { threadTs: `${c}.000100`, following: c % 3 !== 0 } : {}) } } : {}),
      });
    }
    return { slackAccount: accounts.slack };
  });
  const run = await countReads(() => t.query(internal.comma.slackSync.backstopTargets, {}));
  const refs = run.result.flatMap((target) => target.refs);
  report("comma/slackSync:backstopTargets", { rows: 500, errors: run.errors, work: refs.length,
    queries: run.queries, examined: run.examined, gets: run.gets, docs: run.docs });
  expect(run.result.map(({ accountId, since }) => ({ accountId, since }))).toEqual([{ accountId: slackAccount, since: NOW - 20 * 60_000 }]);
  expect(refs).toMatchSnapshot();
  expect(refs).toHaveLength(30);
  expect(run.errors).toBe(0);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 60_000);
