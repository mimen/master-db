import { createHash } from "node:crypto";

import { expect, test } from "vitest";

import { api } from "../_generated/api";
import { ALLOWED_EMAIL } from "../_lib/authed";
import { countReads, report } from "../readCounter.vitest";
import { readTest, SCALE, seedIdentityGraph, seedInbox } from "../readFixture.vitest";

// Production: 152 to 661 documents per call, median 172 (convex logs, 2026-12-08, 50 calls). The client subscribes
// to the newest 25 rows, then 100 at a time; the metric is the first page plus the next one.
const CEILING = 639;
// Both pages as the client sees them, ids and creation times aside, on the baseline build (harness v1, df15f7ea).
const RESULT_SHA256 = "ffea0cebae56c427febfb59a725a21953ca26d0b6fe8be06b96e6ea5adc398f7";

test("listConversations billed reads for the first two pages of a production-size inbox", async () => {
  const t = readTest().withIdentity({ email: ALLOWED_EMAIL });
  await t.run(async (ctx) => {
    await seedIdentityGraph(ctx);
    await seedInbox(ctx);
  });
  const page = (numItems: number, cursor: string | null) => countReads(() => t.query(api.comma.queries.listConversations,
    { paginationOpts: { numItems, cursor } }));
  const first = await page(25, null);
  const second = await page(100, first.result.continueCursor);
  const docs = first.docs + second.docs;
  report("comma/queries:listConversations", { rows: SCALE.imessageConversations, errors: first.errors + second.errors, work: first.result.page.length + second.result.page.length,
    first: first.docs, second: second.docs, examined: first.examined + second.examined, gets: first.gets + second.gets, docs });
  expect(first.result.page).toHaveLength(25);
  expect(second.result.page).toHaveLength(100);
  expect(first.errors + second.errors).toBe(0);
  const rows = [...first.result.page, ...second.result.page].map(({ _id, _creationTime, accountId: _accountId, ...row }) => row);
  expect(createHash("sha256").update(JSON.stringify(rows)).digest("hex")).toBe(RESULT_SHA256);
  expect(docs).toBeLessThanOrEqual(CEILING);
}, 120_000);
