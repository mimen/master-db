import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import { countReads, report } from "../readCounter.vitest";
import { phone, readTest, seedIdentityGraph } from "../readFixture.vitest";

import { legacyRowFingerprint } from "./cleanupPlan";
import { protectedLegacy } from "./protectedLegacy";

// Production: 2,286 calls/day from airtable-humans-sync (every 4 h, 381 batches of 50 cards). Logs of one full run:
// documents per batch min/median/max 7/44/143, mean 47.7, about 537 bytes each. The 7 is protectedDriftCount's
// gets; cards with no handles or no graph match read nothing more, so a batch's cost is its matched cards.
const CEILING = 49;

const NOW = "2026-12-01T00:00:00.000Z";
const approved = new Map(protectedLegacy);
// convex-test stamps _creationTime from Date.now(), so a frozen clock keeps the byte counts identical across runs.
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 7, 12) }));
afterEach(() => {
  vi.useRealTimers();
  protectedLegacy.clear();
  for (const [id, fingerprint] of approved) protectedLegacy.set(id, fingerprint);
});

test("reconcileBatch billed reads for a typical steady-state batch of 50 cards", async () => {
  const t = readTest();
  const { matched } = await t.run(async (ctx) => {
    const people = await seedIdentityGraph(ctx);
    // protectedDriftCount gets seven hard-coded production ids; stand in seven unchanged legacy rows.
    protectedLegacy.clear();
    for (let i = 0; i < approved.size; i++) {
      const id = await ctx.db.insert("identities", { kind: "phone", value: phone(700_000 + i), normalized: phone(700_000 + i),
        source: "airtable_human", message_count: 0, chat_count: 0, is_self: false, created_at: NOW, updated_at: NOW });
      protectedLegacy.set(id, await legacyRowFingerprint((await ctx.db.get(id))!));
    }
    // One matched card of each shape the graph holds: one phone; one phone and an email; two phones.
    const matched = await Promise.all([1, 2, 3].map(async (i) => {
      const person = (await ctx.db.get(people[i]!))!;
      const humanId = person.airtable_human_id!;
      return { humanId, canonicalHumanId: humanId, display_name: `Human ${i}`, first_name: "Human", last_name: String(i),
        phones: person.normalized_phones, emails: person.normalized_emails };
    }));
    return { matched };
  });
  const unmatched = Array.from({ length: 10 }, (_, i) => ({ humanId: `recNoMatch${i}`, canonicalHumanId: `recNoMatch${i}`,
    display_name: `Stranger ${i}`, phones: [phone(800_000 + i)], emails: [] }));
  const empty = Array.from({ length: 37 }, (_, i) => ({ humanId: `recNoHandle${i}`, canonicalHumanId: `recNoHandle${i}`, phones: [], emails: [] }));
  const cards = [...matched, ...unmatched, ...empty];
  const reconcile = () => t.mutation(internal.identity.canonicalReconciliation.reconcileBatch, { cards });
  await reconcile(); // the previous 4-hourly run; afterwards every matched card is unchanged
  const run = await countReads(reconcile);
  report("identity/canonicalReconciliation:reconcileBatch", { rows: cards.length, errors: run.errors, work: run.result.peopleReused + run.result.skippedNoMatch,
    queries: run.queries, examined: run.examined, gets: run.gets, patches: run.patches, writes: run.writes,
    bytesPerDoc: Math.round((run.examinedBytes + run.getBytes) / (run.examined + run.gets)), docs: run.docs });
  expect(cards).toHaveLength(50);
  expect(run.result).toEqual({ peopleReused: 3, identitiesWritten: 5, identitiesRemoved: 0, skippedNoMatch: 10, linksUpdated: 0 });
  expect(run.patches + run.writes).toBe(0);
  expect(run.errors).toBe(0);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 120_000);

