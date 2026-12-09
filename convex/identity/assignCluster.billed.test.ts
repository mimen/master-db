import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { countReads, report } from "../readCounter.vitest";
import { phone, readTest, seedIdentityGraph } from "../readFixture.vitest";

// Production: 3,656 calls/day in one burst from beeper-identity-resolve, 57.1 MB/day, so about 15.6 KB per call
// (usage API 2026-12-01..07; no log sample). resolve.ts calls it once per normalized key with every identity id
// sharing that key; on a daily re-run every one already points at the cluster's person.
const CEILING = 24;

const NOW = "2026-12-01T00:00:00.000Z";
// convex-test stamps _creationTime from Date.now(), so a frozen clock keeps the byte counts identical across runs.
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 7, 12) }));
afterEach(() => vi.useRealTimers());

// Harness v2. The graph gives a person only Apple, iMessage and Airtable rows, so a cluster read 10 documents against
// production's estimated 29 (15.6 KB at 537 B). Production clusters average 2.3 identities (8,433 over 3,656 keys), so
// the gap is the person's other identities: the measured person's cards list four phones, each also seen by Beeper on
// WhatsApp and Signal, which makes the measured phone cluster 5 identities on a person with 22.
async function seedBeeperContact(ctx: Parameters<typeof seedIdentityGraph>[0], person_id: Id<"people">) {
  const person = (await ctx.db.get(person_id))!;
  const contact = person.normalized_phones[0]!;
  const phones = [contact, phone(200_000 + 2), phone(300_000 + 2), phone(400_000 + 2)];
  const base = { message_count: 0, chat_count: 0, is_self: false, created_at: NOW, updated_at: NOW };
  for (const normalized of phones.slice(1)) {
    for (const [source, source_contact_id] of [["apple_contact", "contact-2"], ["airtable_human", person.airtable_human_id!]] as const) {
      await ctx.db.insert("identities", { ...base, person_id, kind: "phone", value: normalized, normalized, source, source_contact_id });
    }
    await ctx.db.insert("identities", { ...base, person_id, kind: "phone", value: normalized, normalized, source: "imessage" });
  }
  for (const [i, normalized] of phones.entries()) {
    for (const network of ["WhatsApp", "Signal"]) {
      const digits = normalized.slice(1);
      await ctx.db.insert("identities", {
        ...base, person_id, kind: network.toLowerCase(), network, value: `@${network.toLowerCase()}_${digits}:beeper.local`, normalized,
        display_name: "Person 2", phone_number: normalized, img_url: `mxc://local.beeper.com/${network.toLowerCase()}_${digits}_avatar`,
        chat_count: 1 + i, source: "participant", first_seen_at: NOW, last_seen_at: NOW,
      });
    }
  }
}

test("assignCluster billed reads for a steady-state phone cluster", async () => {
  const t = readTest();
  const identityIds = await t.run(async (ctx) => {
    const people = await seedIdentityGraph(ctx);
    await seedBeeperContact(ctx, people[2]!);
    const rows = await ctx.db.query("identities").withIndex("by_normalized", (q) => q.eq("normalized", phone(2))).collect();
    return rows.map((row) => row._id);
  });
  const assign = () => t.mutation(internal.identity.internal.assignCluster, { identityIds });
  const personId = await assign(); // yesterday's run; afterwards the person's aggregates are current
  const before = await t.run((ctx) => ctx.db.get(personId!));
  const run = await countReads(assign);
  report("identity/internal:assignCluster", { rows: identityIds.length, errors: run.errors, work: identityIds.length,
    queries: run.queries, examined: run.examined, gets: run.gets, patches: run.patches,
    bytes: run.examinedBytes + run.getBytes, docs: run.docs });
  expect(run.result).toBe(personId);
  expect(identityIds).toHaveLength(5);
  expect(before).toMatchObject({ identity_count: 22, normalized_phones: expect.arrayContaining([phone(2), phone(200_002)]) });
  expect(await t.run((ctx) => ctx.db.get(personId!))).toEqual(before);
  expect(run.patches + run.writes).toBe(0);
  expect(run.errors).toBe(0);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 120_000);
