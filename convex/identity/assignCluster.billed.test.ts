import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import { countReads, report } from "../readCounter.vitest";
import { phone, readTest, seedIdentityGraph } from "../readFixture.vitest";

// Production: 3,656 calls/day in one burst from beeper-identity-resolve, 57.1 MB/day, so about 15.6 KB per call
// (usage API 2026-12-01..07; no log sample). resolve.ts calls it once per normalized key with every identity id
// sharing that key; on a daily re-run every one already points at the cluster's person.
const CEILING = 10;

// convex-test stamps _creationTime from Date.now(), so a frozen clock keeps the byte counts identical across runs.
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 7, 12) }));
afterEach(() => vi.useRealTimers());

test("assignCluster billed reads for a steady-state phone cluster", async () => {
  const t = readTest();
  const identityIds = await t.run(async (ctx) => {
    await seedIdentityGraph(ctx);
    // Person 2: one phone (apple_contact, imessage, airtable_human) and one email (gmail, airtable_human).
    const rows = await ctx.db.query("identities").withIndex("by_normalized", (q) => q.eq("normalized", phone(2))).collect();
    return rows.map((row) => row._id);
  });
  const assign = () => t.mutation(internal.identity.internal.assignCluster, { identityIds });
  const personId = await assign(); // yesterday's run; afterwards the person's aggregates are current
  const run = await countReads(assign);
  report("identity/internal:assignCluster", { rows: identityIds.length, errors: run.errors, work: identityIds.length,
    queries: run.queries, examined: run.examined, gets: run.gets, patches: run.patches,
    bytes: run.examinedBytes + run.getBytes, docs: run.docs });
  expect(run.result).toBe(personId);
  expect(identityIds).toHaveLength(3);
  expect(run.patches + run.writes).toBe(0);
  expect(run.errors).toBe(0);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 120_000);
