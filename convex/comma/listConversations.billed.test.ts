import { createHash } from "node:crypto";

import { expect, test } from "vitest";

import { api } from "../_generated/api";
import { ALLOWED_EMAIL } from "../_lib/authed";
import { countReads, report } from "../readCounter.vitest";
import { readTest, SCALE, seedIdentityGraph, seedInbox, seedSlackThreads, SLACK_THREAD_LAYOUT } from "../readFixture.vitest";

// Production: 152 to 661 documents per call, median 172 (convex logs, 2026-12-08, 50 calls). The client subscribes
// to the newest 25 rows, then 100 at a time; the metric is the first page plus the next one. Harness v2: 39 followed
// Slack threads among those 125 rows, 4 of them shown, as in production.
const CEILING = 481;
// Both pages as the client sees them, ids and creation times aside, on the harness v2 baseline build (4779460f).
const RESULT_SHA256 = "6e283dbbdb3820962d00b6cf60615f018a483d89172d7e3f7341f7614cd861b9";

test("listConversations billed reads for the first two pages of a production-size inbox", async () => {
  const t = readTest().withIdentity({ email: ALLOWED_EMAIL });
  await t.run(async (ctx) => {
    await seedIdentityGraph(ctx);
    await seedInbox(ctx);
    await seedSlackThreads(ctx);
  });
  const page = (numItems: number, cursor: string | null) => countReads(() => t.query(api.comma.queries.listConversations,
    { paginationOpts: { numItems, cursor } }));
  const first = await page(25, null);
  const second = await page(100, first.result.continueCursor);
  const docs = first.docs + second.docs;
  report("comma/queries:listConversations", { rows: SCALE.imessageConversations, threads: SLACK_THREAD_LAYOUT.replaceAll(".", "").length, errors: first.errors + second.errors, work: first.result.page.length + second.result.page.length,
    first: first.docs, second: second.docs, examined: first.examined + second.examined, gets: first.gets + second.gets,
    bytes: first.examinedBytes + first.getBytes + second.examinedBytes + second.getBytes, docs });
  expect(first.result.page).toHaveLength(17);
  expect(second.result.page).toHaveLength(73);
  expect([...first.result.page, ...second.result.page].filter((row) => row.kind === "thread")).toHaveLength(4);
  expect(first.errors + second.errors).toBe(0);
  const rows = [...first.result.page, ...second.result.page].map(({ _id, _creationTime, accountId: _accountId, ...row }) => row);
  expect(createHash("sha256").update(JSON.stringify(rows)).digest("hex")).toBe(RESULT_SHA256);
  expect(docs).toBeLessThanOrEqual(CEILING);
}, 120_000);
