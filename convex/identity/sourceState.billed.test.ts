import { createHash } from "node:crypto";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import { countReads, report } from "../readCounter.vitest";
import { phone, readTest, SCALE, seedIdentityGraph } from "../readFixture.vitest";

import { legacyRowFingerprint } from "./cleanupPlan";
import { protectedLegacy } from "./protectedLegacy";

// Production: 42 calls/week, 13.4 MB/day, about 2.23 MB per call (usage API 2026-12-01..07). The contract's log sample
// read 4,412 documents: every person, every airtable_human identity, and the 7 protected gets. Once per sync run.
const CEILING = 3_870;
// The result on the baseline build (harness v1 of this site, 4779460f).
const RESULT_SHA256 = "bf66dad0913421faf6f7203c1243eb591e35a062a34ef8b93b02fe187806551e";

const NOW = "2026-12-01T00:00:00.000Z";
const approved = new Map(protectedLegacy);
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 7, 12) }));
afterEach(() => {
  vi.useRealTimers();
  protectedLegacy.clear();
  for (const [id, fingerprint] of approved) protectedLegacy.set(id, fingerprint);
});

test("sourceState billed reads on the production-size identity graph", async () => {
  const t = readTest();
  await t.run(async (ctx) => {
    await seedIdentityGraph(ctx);
    // protectedDriftCount gets seven hard-coded production ids; stand in seven unchanged legacy rows.
    protectedLegacy.clear();
    for (let i = 0; i < approved.size; i++) {
      const id = await ctx.db.insert("identities", { kind: "phone", value: phone(700_000 + i), normalized: phone(700_000 + i),
        source: "airtable_human", message_count: 0, chat_count: 0, is_self: false, created_at: NOW, updated_at: NOW });
      protectedLegacy.set(id, await legacyRowFingerprint((await ctx.db.get(id))!));
    }
    // One legacy row outside the protected set, and one person linked to a Human the graph has no identity for.
    await ctx.db.insert("identities", { kind: "phone", value: phone(710_000), normalized: phone(710_000), source: "airtable_human",
      message_count: 0, chat_count: 0, is_self: false, created_at: NOW, updated_at: NOW });
    await ctx.db.insert("people", { display_name: "Linked only", normalized_phones: [], normalized_emails: [], identity_count: 0,
      message_count: 0, is_self: false, auto_clustered: false, airtable_human_id: "recLinkedOnly", created_at: NOW, updated_at: NOW });
  });
  const run = await countReads(() => t.query(internal.identity.canonicalReconciliation.sourceState, {}));
  report("identity/canonicalReconciliation:sourceState", { rows: SCALE.people + 1, errors: run.errors, work: run.result.humanIds.length,
    queries: run.queries, examined: run.examined, gets: run.gets, docs: run.docs });
  expect(run.result.legacyCount).toBe(1);
  expect(run.result.humanIds).toContain("recLinkedOnly");
  expect(createHash("sha256").update(JSON.stringify(run.result)).digest("hex")).toBe(RESULT_SHA256);
  expect(run.errors).toBe(0);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 120_000);

test("sourceState lists people-only Human ids in creation order", async () => {
  const t = readTest();
  await t.run(async (ctx) => {
    for (const airtable_human_id of ["recZ", "recA", undefined, "recM"]) {
      await ctx.db.insert("people", { display_name: "Linked", normalized_phones: [], normalized_emails: [], identity_count: 0, message_count: 0,
        is_self: false, auto_clustered: false, ...(airtable_human_id ? { airtable_human_id } : {}), created_at: NOW, updated_at: NOW });
    }
  });
  protectedLegacy.clear();
  expect(await t.query(internal.identity.canonicalReconciliation.sourceState, {})).toEqual({ humanIds: ["recZ", "recA", "recM"], legacyCount: 0 });
});
