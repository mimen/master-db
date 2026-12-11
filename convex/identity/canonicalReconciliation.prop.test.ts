import { makeFunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { normalizeEmail, normalizePhone } from "../../apps/imsg/shared/address";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { toContactCard } from "./airtableSync";
import { canonicalDisplay, contactValues, type CanonicalContact } from "./canonicalContacts";
import {
  fingerprint,
  semanticStateProof,
  stateProof,
  stateProofSummary,
  type CleanupPlan,
  type SemanticGuard,
  type State,
} from "./cleanupPlan";
import { ingestOneCard } from "./ingestContacts";
import { personAggregatePatch, recomputePersonAggregates } from "./internal";
import { assertProtectedPlan, protectedDriftCount, protectedLegacy } from "./protectedLegacy";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);

type SnapshotCard = {
  humanId: string;
  canonicalHumanId: string | null;
  display_name?: string;
  first_name?: string;
  last_name?: string;
  phones: string[];
  emails: string[];
};

const reconcileBatchRef = makeFunctionReference<
  "mutation",
  {
    cards: SnapshotCard[];
    expectedStateFingerprint?: string;
    expectedPostwriteFingerprint?: string;
    semanticGuard?: SemanticGuard;
  },
  {
    peopleReused: number;
    identitiesWritten: number;
    identitiesRemoved: number;
    skippedNoMatch: number;
    linksUpdated: number;
  }
>("identity/canonicalReconciliation:reconcileBatch");

const removeLegacyRef = makeFunctionReference<
  "mutation",
  { plan: CleanupPlan },
  { removed: number; beforeFingerprint: string; afterFingerprint: string }
>("identity/canonicalReconciliation:removeLegacy");

const sourceStateRef = makeFunctionReference<
  "query",
  Record<string, never>,
  { humanIds: string[]; legacyCount: number }
>("identity/canonicalReconciliation:sourceState");

const approvedProtected = new Map(protectedLegacy);
beforeEach(() => {
  protectedLegacy.clear();
});
afterEach(() => {
  protectedLegacy.clear();
  for (const [id, fp] of approvedProtected) protectedLegacy.set(id, fp);
});

const readState = (t: ReturnType<typeof convexTest>): Promise<State> =>
  t.run(async (ctx) => ({
    people: await ctx.db.query("people").collect(),
    identities: await ctx.db.query("identities").collect(),
  }));

describe("Canonical contacts and reconciliation property tests", () => {
  // Bug history: 9d5c4f27 (and supersedes 4623b18b) — all canonical contacts pulled, deduplicated, primary ordered first.
  test("[9d5c4f27] contactValues deduplicates per (humanId, channel) with primary first; toContactCard carries every secondary contact", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            humanId: fc.constantFrom("recAAA00000000001", "recBBB00000000002"),
            channel: fc.constantFrom<"sms" | "email">("sms", "email"),
            value: fc.constantFrom("+16195550101", "+16195550102", "a@example.test", "b@example.test", "c@example.test"),
            primary: fc.boolean(),
          }),
          { minLength: 0, maxLength: 16 },
        ),
        (contacts: CanonicalContact[]) => {
          for (const id of ["recAAA00000000001", "recBBB00000000002"]) {
            for (const ch of ["sms", "email"] as const) {
              const values = contactValues(contacts, id, ch);
              const matching = contacts.filter((c) => c.humanId === id && c.channel === ch);
              const expectedSet = new Set(matching.map((c) => c.value));
              expect(new Set(values)).toEqual(expectedSet);
              expect(values.length).toBe(expectedSet.size);
              const primaryValues = new Set(matching.filter((c) => c.primary).map((c) => c.value));
              if (primaryValues.size > 0) {
                expect(primaryValues.has(values[0]!)).toBe(true);
              }
            }
            const card = toContactCard({ id, fields: { Name: "Test", "First Name": "T", "Last Name": "L" } }, contacts);
            const expectedPhones = contactValues(contacts, id, "sms");
            const expectedEmails = contactValues(contacts, id, "email");
            if (expectedPhones.length === 0 && expectedEmails.length === 0) {
              expect(card).toBeNull();
            } else {
              expect(card).toEqual({
                display_name: "Test",
                first_name: "T",
                last_name: "L",
                phones: expectedPhones,
                emails: expectedEmails,
                airtable_record_id: id,
              });
            }
          }
        },
      ),
      { numRuns: 80 },
    );
  });

  // Bug history: 30070c74 — canonicalDisplay stays inside canonical membership; reconcileBatch handles redirects, withdrawals, tombstones, and preserves independent sources.
  test("[30070c74] canonicalDisplay never returns a revoked scalar, and reconcileBatch redirects/withdraws/tombstones without deleting independent sources", async () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"email" | "sms">("email", "sms"),
        fc.option(fc.constantFrom("A@Example.Test", "revoked@example.test", "(619) 555-0101", "+16195559999", "   "), { nil: undefined }),
        fc.array(fc.constantFrom("a@example.test", "b@example.test", "+16195550101", "+16195550102"), { minLength: 0, maxLength: 4 }),
        (channel, primary, values) => {
          const shown = canonicalDisplay(primary, values, channel);
          const norm = channel === "email" ? normalizeEmail : normalizePhone;
          if (values.length === 0) {
            expect(shown).toBeUndefined();
          } else {
            expect(shown).toBeDefined();
            const normValues = new Set(values.map(norm));
            expect(normValues.has(norm(shown!))).toBe(true);
            if (primary && norm(primary) && normValues.has(norm(primary))) {
              expect(shown).toBe(primary);
            } else {
              expect(shown).toBe(values[0]);
            }
          }
        },
      ),
      { numRuns: 80 },
    );

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<"same" | "redirect" | "tombstone">("same", "redirect", "tombstone"),
        fc.array(fc.constantFrom("extra1@example.test", "extra2@example.test"), { minLength: 0, maxLength: 2 }),
        fc.boolean(),
        async (mode, nextExtraEmails, includeUnlinkedCanon) => {
          const t = convexTest(schema, modules);
          const appleEmail = "apple@example.test";
          await t.run(async (ctx) => {
            await ingestOneCard(ctx, "apple_contact", { phones: [], emails: [appleEmail] }, false);
            await ingestOneCard(
              ctx,
              "airtable_human",
              { airtable_record_id: "recOLD00000000001", source_contact_id: "recOLD00000000001", phones: [], emails: [appleEmail, "withdrawn@example.test"] },
              true,
            );
            if (includeUnlinkedCanon) {
              await ctx.db.insert("identities", {
                person_id: undefined,
                kind: "email",
                value: "orphan-canon@example.test",
                normalized: "orphan-canon@example.test",
                source: "airtable_human",
                source_contact_id: "recOLD00000000001",
                message_count: 0,
                chat_count: 0,
                is_self: false,
                created_at: "t0",
                updated_at: "t0",
              });
            }
          });
          const canonicalHumanId = mode === "same" ? "recOLD00000000001" : mode === "redirect" ? "recNEW00000000002" : null;
          const nextEmails = [...new Set([appleEmail, ...nextExtraEmails])];
          await t.mutation(reconcileBatchRef, {
            cards: [{
              humanId: "recOLD00000000001",
              canonicalHumanId,
              phones: [],
              emails: nextEmails,
            }],
          });

          const after = await readState(t);
          // Independent apple_contact identity MUST always survive.
          expect(after.identities.filter((r) => r.source === "apple_contact")).toHaveLength(1);
          const person = after.people[0]!;
          expect(personAggregatePatch(person, after.identities.filter((r) => r.person_id === person._id))).toBeNull();
          if (mode === "tombstone") {
            expect(person.airtable_human_id).toBeUndefined();
            expect(after.identities.filter((r) => r.source === "airtable_human")).toHaveLength(0);
          } else if (mode === "redirect") {
            expect(person.airtable_human_id).toBe("recNEW00000000002");
            expect(after.identities.filter((r) => r.source === "airtable_human").every((r) => r.source_contact_id === "recNEW00000000002")).toBe(true);
            expect(after.identities.some((r) => r.value === "withdrawn@example.test")).toBe(false);
          } else {
            expect(person.airtable_human_id).toBe("recOLD00000000001");
            expect(after.identities.some((r) => r.value === "withdrawn@example.test")).toBe(false);
          }
        },
      ),
      { numRuns: 18 },
    );
  });

  // Bug history: cffaee01, 28224492, 1dfe8cd1, 3918f6ec, 6911ee1a — batch size cap, paired SHA-256 proofs, pre/post drift rollback, identifier-loss guard.
  test("[cffaee01][28224492][1dfe8cd1][3918f6ec][6911ee1a] reconcileBatch enforces <=50 cap, paired SHA-256 proofs, atomic pre/post drift rollback, and touched identifier-loss guard", async () => {
    const validHex = "a".repeat(64);
    const otherHex = "b".repeat(64);
    const emptyGuard: SemanticGuard = {
      allowAppleUpdatedAt: false,
      legacyOwnerRows: [],
      derivedPeople: [],
      initialFingerprint: "",
      beforeRemovalFingerprint: "",
      afterRemovalFingerprint: "",
      legacyFingerprint: "",
    };

    // 1. Batch cap > 50 always rejects; <= 50 succeeds.
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 51, max: 60 }), async (n) => {
        const t = convexTest(schema, modules);
        const cards: SnapshotCard[] = Array.from({ length: n }, (_, i) => ({
          humanId: `rec${String(i).padStart(14, "0")}`,
          canonicalHumanId: `rec${String(i).padStart(14, "0")}`,
          phones: [],
          emails: [],
        }));
        await expect(t.mutation(reconcileBatchRef, { cards })).rejects.toThrow("exceeds 50 Humans");
      }),
      { numRuns: 6 },
    );

    // 2. Any unpaired or non-64-hex proof (including guard alone) always rejects atomically.
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<
          | { pre?: string; post?: string; guard?: SemanticGuard }
        >(
          { guard: emptyGuard },
          { pre: validHex },
          { post: validHex },
          { pre: "short", post: validHex },
          { pre: validHex, post: "short" },
          { pre: "Z".repeat(64), post: validHex },
          { pre: validHex, post: "Z".repeat(64) },
          { pre: "", post: validHex },
          { pre: validHex, post: "" },
        ),
        async (badProof) => {
          const t = convexTest(schema, modules);
          await t.run((ctx) => ingestOneCard(ctx, "apple_contact", { phones: [], emails: ["keep@example.test"] }, false));
          const before = await readState(t);
          await expect(
            t.mutation(reconcileBatchRef, {
              cards: [{ humanId: "recAAAAAAAAAAAAAA", canonicalHumanId: "recAAAAAAAAAAAAAA", phones: [], emails: ["keep@example.test", "added@example.test"] }],
              expectedStateFingerprint: badProof.pre,
              expectedPostwriteFingerprint: badProof.post,
              semanticGuard: badProof.guard,
            }),
          ).rejects.toThrow("Paired SHA-256 cleanup batch proofs required");
          expect(await readState(t)).toEqual(before);
        },
      ),
      { numRuns: 18 },
    );

    // 3. Pre-write drift, post-write drift, non-touched withdrawal (allowed with matching proofs), and touched identifier loss (rejected).
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z]{3,8}$/),
        async (tag) => {
          const t = convexTest(schema, modules);
          const anchor = `anchor-${tag}@example.test`;
          const onlyCanon = `only-${tag}@example.test`;
          await t.run(async (ctx) => {
            await ingestOneCard(ctx, "apple_contact", { phones: [], emails: [anchor] }, false);
            await ingestOneCard(
              ctx,
              "airtable_human",
              { airtable_record_id: "recAAAAAAAAAAAAAA", source_contact_id: "recAAAAAAAAAAAAAA", phones: [], emails: [anchor, onlyCanon] },
              true,
            );
          });
          const before = await readState(t);
          const preFull = (await stateProof(before)).fingerprint;
          const withdrawCards: SnapshotCard[] = [{
            humanId: "recAAAAAAAAAAAAAA",
            canonicalHumanId: "recAAAAAAAAAAAAAA",
            phones: [],
            emails: [anchor],
          }];

          // Pre-write drift rejects atomically.
          await expect(
            t.mutation(reconcileBatchRef, {
              cards: withdrawCards,
              expectedStateFingerprint: preFull === otherHex ? validHex : otherHex,
              expectedPostwriteFingerprint: preFull,
            }),
          ).rejects.toThrow("pre-write state drift");
          expect(await readState(t)).toEqual(before);

          // Post-write drift rejects and rolls back the withdrawal atomically.
          await expect(
            t.mutation(reconcileBatchRef, {
              cards: withdrawCards,
              expectedStateFingerprint: preFull,
              expectedPostwriteFingerprint: preFull,
            }),
          ).rejects.toThrow("post-write state drift");
          expect(await readState(t)).toEqual(before);

          // Touched scope rejects losing the last copy of onlyCanon atomically.
          const touchedGuard: SemanticGuard = {
            scope: "touched",
            touchedPersonIds: before.people.map((p) => p._id),
            allowAppleUpdatedAt: true,
            legacyOwnerRows: [],
            derivedPeople: [],
            initialFingerprint: "",
            beforeRemovalFingerprint: "",
            afterRemovalFingerprint: "",
            legacyFingerprint: "",
          };
          const touchedPre = (await semanticStateProof(before, touchedGuard, withdrawCards)).fingerprint;
          await expect(
            t.mutation(reconcileBatchRef, {
              cards: withdrawCards,
              semanticGuard: touchedGuard,
              expectedStateFingerprint: touchedPre,
              expectedPostwriteFingerprint: touchedPre,
            }),
          ).rejects.toThrow("newly lose an identifier");
          expect(await readState(t)).toEqual(before);

          // Full (non-touched) paired proof ALLOWS a reviewed withdrawal when postwrite proof matches.
          // Compute exact postwrite fingerprint on an equivalent post-withdrawal state inside t via rollback.
          let expectedPost = "";
          const rb = new Error("rb");
          try {
            await t.run(async (ctx) => {
              const canon = (await ctx.db.query("identities").collect()).find((r) => r.value === onlyCanon)!;
              await ctx.db.delete(canon._id);
              await recomputePersonAggregates(ctx, canon.person_id!);
              expectedPost = (await stateProof({
                people: await ctx.db.query("people").collect(),
                identities: await ctx.db.query("identities").collect(),
              })).fingerprint;
              throw rb;
            });
          } catch (e) {
            if (e !== rb) throw e;
          }
          const res = await t.mutation(reconcileBatchRef, {
            cards: withdrawCards,
            expectedStateFingerprint: preFull,
            expectedPostwriteFingerprint: expectedPost,
          });
          expect(res.identitiesRemoved).toBe(1);
        },
      ),
      { numRuns: 8 },
    );
  });

  // Bug history: ea96b930, c9dfa8e9, ee0a112e, ef267cec, 936475be, 3739329d — summary parity, semantic/touched proofs, protected legacy guards, and atomic removeLegacy.
  test("[ea96b930][c9dfa8e9][ee0a112e][ef267cec][936475be][3739329d] stateProofSummary matches stateProof, semantic/touched guards bound drift, and protected legacy rows survive cleanup", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 3 }),
        fc.boolean(),
        fc.boolean(),
        async (extraLegacyCount, includeProtected, allowAppleUpdatedAt) => {
          const t = convexTest(schema, modules);
          await t.run(async (ctx) => {
            // Seed an unlinked non-legacy orphan BEFORE linked identities so `continue -> break` skips linked rows.
            await ctx.db.insert("identities", {
              person_id: undefined,
              kind: "email",
              value: "orphan-beeper@example.test",
              normalized: "orphan-beeper@example.test",
              source: "participant",
              message_count: 0,
              chat_count: 0,
              is_self: false,
              created_at: "t0",
              updated_at: "t0",
            });
            // Person 1: carries legacy + canonical replacement + independent apple backup (so identifiers are preserved on retirement).
            const base = await ingestOneCard(ctx, "apple_contact", { phones: [], emails: ["shared@example.test", "apple-only@example.test"] }, false);
            if (base.outcome !== "created") throw new Error("expected created");
            await ingestOneCard(
              ctx,
              "airtable_human",
              { airtable_record_id: "recAAAAAAAAAAAAAA", source_contact_id: "recAAAAAAAAAAAAAA", phones: [], emails: ["shared@example.test"] },
              true,
            );
            for (let i = 0; i < extraLegacyCount; i++) {
              const email = `leg-${i}@example.test`;
              await ctx.db.insert("identities", {
                person_id: base.personId,
                kind: "email",
                value: email,
                normalized: email,
                source: "apple_contact",
                message_count: 0,
                chat_count: 0,
                is_self: false,
                created_at: "t0",
                updated_at: "t0",
              });
              await ctx.db.insert("identities", {
                person_id: base.personId,
                kind: "email",
                value: email,
                normalized: email,
                source: "airtable_human",
                message_count: 0,
                chat_count: 0,
                is_self: false,
                created_at: "t0",
                updated_at: "t0",
              });
            }
            await recomputePersonAggregates(ctx, base.personId);

            // Person 2: unaffected person with an unowned stale primary_handle (verifies removeLegacy never touches unaffected people!).
            const unaffected = await ingestOneCard(ctx, "apple_contact", { phones: [], emails: ["untouched@example.test"] }, false);
            if (unaffected.outcome !== "created") throw new Error("expected created");
            await ctx.db.patch(unaffected.personId, { primary_handle: "untouched-stale@example.test" });

            // Also seed an unlinked legacy orphan (covers !row.person_id in retirement loop).
            await ctx.db.insert("identities", {
              person_id: undefined,
              kind: "email",
              value: "shared@example.test",
              normalized: "shared@example.test",
              source: "airtable_human",
              message_count: 0,
              chat_count: 0,
              is_self: false,
              created_at: "t0",
              updated_at: "t0",
            });
          });

          const before = await readState(t);
          // 1. ea96b930: stateProofSummary parity with stateProof.
          const fullProof = await stateProof(before);
          const summaryProof = await stateProofSummary(before);
          expect(summaryProof.fingerprint).toBe(fullProof.fingerprint);
          expect(summaryProof.replacementFingerprint).toBe(fullProof.replacementFingerprint);
          expect(summaryProof.replacements).toEqual(fullProof.replacements);
          expect(summaryProof.legacyIds).toEqual(fullProof.legacy.map((e) => e.id));

          // 2. c9dfa8e9: allowAppleUpdatedAt permits apple_contact updated_at drift iff true.
          const baseScope: SemanticGuard = {
            allowAppleUpdatedAt,
            legacyOwnerRows: [],
            derivedPeople: [],
            initialFingerprint: "",
            beforeRemovalFingerprint: "",
            afterRemovalFingerprint: "",
            legacyFingerprint: "",
          };
          const semBefore = await semanticStateProof(before, baseScope);
          const appleMutated: State = globalThis.structuredClone(before);
          const appleRow = appleMutated.identities.find((r) => r.source === "apple_contact")!;
          appleRow.updated_at = "mutated-ts";
          const semAfterAppleTs = await semanticStateProof(appleMutated, baseScope);
          if (allowAppleUpdatedAt) {
            expect(semAfterAppleTs.fingerprint).toBe(semBefore.fingerprint);
          } else {
            expect(semAfterAppleTs.fingerprint).not.toBe(semBefore.fingerprint);
          }

          // 3. 936475be + ef267cec: protected legacy registration, drift detection, and exact exclusion during removeLegacy.
          protectedLegacy.clear();
          const protectedEntry = includeProtected ? fullProof.legacy[0]! : undefined;
          if (protectedEntry) {
            protectedLegacy.set(protectedEntry.id, protectedEntry.fingerprint);
            // Unmodified protected row has 0 drift.
            const drift0 = await t.run((ctx) => protectedDriftCount((id) => ctx.db.get(id)));
            expect(drift0).toBe(0);
            // Mutating protected row immediately triggers drift and blocks reconcileBatch.
            await t.run((ctx) => ctx.db.patch(protectedEntry.id, { display_name: "Tampered" }));
            const drift1 = await t.run((ctx) => protectedDriftCount((id) => ctx.db.get(id)));
            expect(drift1).toBe(1);
            await expect(
              t.mutation(reconcileBatchRef, { cards: [] }),
            ).rejects.toThrow("Protected legacy identity drift");
            expect((await t.query(sourceStateRef, {})).legacyCount).toBe(fullProof.legacy.length);
            // Restore original display_name.
            await t.run((ctx) => ctx.db.patch(protectedEntry.id, { display_name: undefined }));
          }

          // 4. Build exact touched-scope plan and verify drift rejections (legacyFingerprint, legacyIds length, partial legacyIds mismatch) before applying.
          const touchedPersonIds = before.people.filter((p) => p.airtable_human_id).map((p) => p._id);
          const touchedGuardBase: SemanticGuard = {
            scope: "touched",
            touchedPersonIds,
            allowAppleUpdatedAt: true,
            legacyOwnerRows: [],
            derivedPeople: [],
            initialFingerprint: "",
            beforeRemovalFingerprint: "",
            afterRemovalFingerprint: "",
            legacyFingerprint: "",
          };
          const touchedBefore = await semanticStateProof(before, touchedGuardBase);
          const protectedSet = new Set(protectedEntry ? [protectedEntry.id] : []);
          const retiringIds = new Set(fullProof.legacy.filter((e) => !protectedSet.has(e.id)).map((e) => e.id));

          // Predict after-state via rolled-back transaction.
          let predictedFullAfter = "";
          let predictedTouchedAfter = "";
          const rb = new Error("predict");
          try {
            await t.run(async (ctx) => {
              const aff = new Set<Id<"people">>();
              for (const id of retiringIds) {
                const row = await ctx.db.get(id);
                if (row?.person_id) aff.add(row.person_id);
                await ctx.db.delete(id);
              }
              for (const pid of aff) await recomputePersonAggregates(ctx, pid);
              const predState = {
                people: await ctx.db.query("people").collect(),
                identities: await ctx.db.query("identities").collect(),
              };
              predictedFullAfter = (await stateProof(predState)).fingerprint;
              predictedTouchedAfter = (await semanticStateProof(predState, touchedGuardBase)).fingerprint;
              throw rb;
            });
          } catch (e) {
            if (e !== rb) throw e;
          }

          const touchedPlan: CleanupPlan = {
            initialFingerprint: fullProof.fingerprint,
            cardsFingerprint: "prop",
            beforeRemovalFingerprint: fullProof.fingerprint,
            afterRemovalFingerprint: predictedFullAfter,
            replacementFingerprint: fullProof.replacementFingerprint,
            legacy: fullProof.legacy,
            ...(protectedEntry ? { protectedLegacy: [protectedEntry] } : {}),
            semanticGuard: {
              ...touchedGuardBase,
              initialFingerprint: touchedBefore.fingerprint,
              beforeRemovalFingerprint: touchedBefore.fingerprint,
              afterRemovalFingerprint: predictedTouchedAfter,
              legacyFingerprint: touchedBefore.legacyFingerprint,
            },
          };
          expect(() => assertProtectedPlan(touchedPlan)).not.toThrow();

          // ee0a112e: empty or duplicate touchedPersonIds rejected by assertProtectedPlan.
          expect(() => assertProtectedPlan({
            ...touchedPlan,
            semanticGuard: { ...touchedPlan.semanticGuard!, touchedPersonIds: [] },
          })).toThrow("Exact touched person scope required");
          expect(() => assertProtectedPlan({
            ...touchedPlan,
            semanticGuard: { ...touchedPlan.semanticGuard!, touchedPersonIds: [touchedPersonIds[0]!, touchedPersonIds[0]!] },
          })).toThrow("Exact touched person scope required");

          // Drift checks on removeLegacy:
          // (a) legacyFingerprint mismatch only
          await expect(t.mutation(removeLegacyRef, {
            plan: { ...touchedPlan, semanticGuard: { ...touchedPlan.semanticGuard!, legacyFingerprint: "bad" } },
          })).rejects.toThrow("Cleanup plan drift");

          // (b) legacyIds length mismatch only (extra entry when not protected)
          if (!includeProtected) {
            await expect(t.mutation(removeLegacyRef, {
              plan: { ...touchedPlan, legacy: touchedPlan.legacy.slice(0, -1) },
            })).rejects.toThrow("Cleanup plan drift");
          }

          // (c) legacyIds partial mismatch (keep index 0 matching, swap last entry's id -> kills .some -> .every)
          if (!includeProtected && touchedPlan.legacy.length >= 2) {
            const swapped = [...touchedPlan.legacy];
            swapped[swapped.length - 1] = { ...swapped[swapped.length - 1]!, id: touchedPlan.legacy[0]!.id };
            await expect(t.mutation(removeLegacyRef, {
              plan: { ...touchedPlan, legacy: swapped },
            })).rejects.toThrow("Cleanup plan drift");
          }

          // (d) full-scope (no semanticGuard) legacy fingerprint mismatch with matching beforeRemovalFingerprint -> kills line 127 || -> &&
          const badFullPlan: CleanupPlan = {
            initialFingerprint: fullProof.fingerprint,
            cardsFingerprint: "prop",
            beforeRemovalFingerprint: fullProof.fingerprint,
            afterRemovalFingerprint: predictedFullAfter,
            replacementFingerprint: fullProof.replacementFingerprint,
            legacy: fullProof.legacy.map((e, idx) => (idx === fullProof.legacy.length - 1 ? { ...e, fingerprint: "0".repeat(64) } : e)),
            ...(protectedEntry ? { protectedLegacy: [protectedEntry] } : {}),
          };
          if (!includeProtected || fullProof.legacy.length >= 2) {
            await expect(t.mutation(removeLegacyRef, { plan: badFullPlan })).rejects.toThrow("Cleanup plan drift");
          }

          // (e) Valid touched-scope removeLegacy succeeds atomically, preserves protected rows and unaffected person, retires all non-protected legacy rows.
          const receipt = await t.mutation(removeLegacyRef, { plan: touchedPlan });
          expect(receipt.removed).toBe(retiringIds.size);
          const after = await readState(t);
          if (protectedEntry) {
            expect(after.identities.some((r) => r._id === protectedEntry.id)).toBe(true);
          }
          for (const id of retiringIds) {
            expect(after.identities.some((r) => r._id === id)).toBe(false);
          }
          // Affected person's stored aggregates match its remaining identities exactly.
          const touchedAfter = after.people.find((p) => p.airtable_human_id === "recAAAAAAAAAAAAAA")!;
          expect(touchedAfter.identity_count).toBe(after.identities.filter((r) => r.person_id === touchedAfter._id).length);
          expect(touchedAfter.identity_count).toBeGreaterThanOrEqual(2);
          expect(personAggregatePatch(touchedAfter, after.identities.filter((r) => r.person_id === touchedAfter._id))).toBeNull();
          // Unaffected person's primary_handle was untouched.
          const untouchedAfter = after.people.find((p) => p.normalized_emails.includes("untouched@example.test"));
          expect(untouchedAfter?.primary_handle).toBe("untouched-stale@example.test");
          expect(await fingerprint(after.identities.map((r) => r._id).sort())).toBeTruthy();
        },
      ),
      { numRuns: 8 },
    );
  });
});
