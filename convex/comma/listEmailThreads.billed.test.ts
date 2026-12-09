import { createHash } from "node:crypto";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { ALLOWED_EMAIL } from "../_lib/authed";
import { countReads, report } from "../readCounter.vitest";
import { email, readTest, seedIdentityGraph } from "../readFixture.vitest";

// Production: 36 calls/day, 18.8 MB/day, about 528 KB per call (usage API 2026-12-01..07). The Mail workspace and the
// Today hook subscribe to the newest 50 inbox threads; the metric is that first page.
const CEILING = 157;
// The page as the client sees it, ids and creation times aside, on the baseline build (harness v1 of this site, 4779460f).
const RESULT_SHA256 = "500352de7c05a9ddc53dc04ed411bb570fbb2fe217b78f0857b24b4048c6facc";

const NOW = Date.UTC(2026, 11, 7, 12);
const SELF = "me@example.test";
const THREADS = 120;

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW }));
afterEach(() => vi.useRealTimers());

const bytesOf = (run: { examinedBytes: number; getBytes: number; patchBytes: number }) => run.examinedBytes + run.getBytes + run.patchBytes;

/**
 * THREADS inbox threads, newest last: three in five with one correspondent, the rest with two to four; one in six last
 * answered by Milad. Correspondents are the identity graph's emails, so half resolve to a person.
 */
async function seedMailbox(t: ReturnType<typeof readTest>, accountId: Awaited<ReturnType<typeof insertAccount>>) {
  for (let i = 0; i < THREADS; i++) {
    const threadId = `thread-${i}`;
    const people = Array.from({ length: i % 5 < 3 ? 1 : 2 + (i % 3) }, (_, p) => email((i * 7 + p * 13) % 1_700));
    const at = NOW - (THREADS - i) * 3_600_000;
    const messages = people.map((address, m) => ({
      id: `${threadId}-${m}`, threadId, internalDate: at + m * 60_000, labelIds: ["INBOX", ...(m === people.length - 1 ? ["UNREAD"] : [])],
      from: { address, name: `Sender ${m}` as string | null }, to: [{ address: SELF, name: null }], cc: people.filter((other) => other !== address).map((other) => ({ address: other, name: null })),
      subject: `Subject ${i}`, snippet: "synthetic", bulk: false, text: `Synthetic body ${threadId} `.repeat(20), model: {},
    }));
    if (i % 6 === 5) {
      messages.push({ ...messages[0]!, id: `${threadId}-reply`, internalDate: at + 30 * 60_000, labelIds: ["INBOX", "SENT"],
        from: { address: SELF, name: null }, to: people.map((address) => ({ address, name: null })), cc: [] });
    }
    await t.mutation(internal.comma.gmailSync.ingestThread, { accountId, threadId, messages, quiet: true, historyId: String(100 + i) });
  }
}

const insertAccount = (t: ReturnType<typeof readTest>) => t.run((ctx) => ctx.db.insert("comma_accounts", {
  platform: "gmail", externalId: SELF, label: SELF, selfHandles: [SELF], health: "ok", createdAt: 1,
}));

test("listEmailThreads billed reads for the first page of a production-size inbox", async () => {
  const base = readTest();
  await base.run((ctx) => seedIdentityGraph(ctx));
  await seedMailbox(base, await insertAccount(base));
  const t = base.withIdentity({ email: ALLOWED_EMAIL });
  const run = await countReads(() => t.query(api.comma.queries.listEmailThreads, { paginationOpts: { numItems: 50, cursor: null } }));
  report("comma/queries:listEmailThreads", { rows: THREADS, errors: run.errors, work: run.result.page.length,
    queries: run.queries, examined: run.examined, gets: run.gets, bytes: bytesOf(run), docs: run.docs });
  expect(run.result.page).toHaveLength(50);
  expect(run.result.page.filter((row) => row.lastMessage?.isFromMe)).toHaveLength(9);
  expect(run.errors).toBe(0);
  const rows = run.result.page.map(({ _id, _creationTime, accountId: _accountId, ...row }) => row);
  expect(createHash("sha256").update(JSON.stringify(rows)).digest("hex")).toBe(RESULT_SHA256);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 120_000);
