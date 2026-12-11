import { convexTest } from "convex-test";
import fc from "fast-check";
import { afterEach, describe, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { ingestOneCard, type ContactCard } from "./ingestContacts";
import { personAggregatePatch, pickPrimaryNameIdentity, upsertIdentityCandidate } from "./internal";
import { aggregateIdentityCandidates, type RawIdentityCandidate } from "./resolve";
import { handleIngestContacts } from "./sync/handleIngestContacts";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);

afterEach(() => {
  vi.unstubAllEnvs();
});

const optName = fc.option(fc.constantFrom("Alice", "Bob Smith", "Charlie", "D", "Longer Display Name"), { nil: undefined });

describe("Identity ingest, aggregates, resolver, and admin property tests", () => {
  // Bug history: 3fd2b0b5 (clear unsupported primary_handle) + ed4e93f3 (Slack user id never in normalized_phones) + idempotence & permutation invariants.
  test("[3fd2b0b5][ed4e93f3] personAggregatePatch clears unowned primary_handle, keeps Slack IDs out of normalized_phones, respects display_name_locked, and is idempotent", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            kind: fc.constantFrom("phone", "email", "slack", "imessage"),
            source: fc.constantFrom("apple_contact", "airtable_human", "manual", "participant", "slack"),
            normalized: fc.constantFrom("+16195550101", "+16195550102", "a@example.test", "b@example.test", "U01SLACK99", "U02SLACK88", ""),
            display_name: optName,
            first_name: optName,
            last_name: optName,
            nickname: optName,
            message_count: fc.integer({ min: 0, max: 500 }),
            is_self: fc.boolean(),
            img_url: fc.option(fc.constantFrom("https://slack.test/a.png", "https://slack.test/b.png"), { nil: undefined }),
          }),
          { minLength: 0, maxLength: 10 },
        ),
        fc.option(fc.constantFrom("+16195550101", "a@example.test", "U01SLACK99", "stale@example.test"), { nil: undefined }),
        fc.boolean(),
        (rawIds, initialPrimary, locked) => {
          const identities = rawIds.map((r, idx) => ({
            _id: `id-${idx}` as Id<"identities">,
            _creationTime: idx + 1,
            person_id: "person-1" as Id<"people">,
            kind: r.kind,
            value: r.normalized,
            normalized: r.normalized,
            source: r.source,
            display_name: r.display_name,
            first_name: r.first_name,
            last_name: r.last_name,
            nickname: r.nickname,
            message_count: r.message_count,
            chat_count: 0,
            is_self: r.is_self,
            img_url: r.img_url,
            created_at: "t0",
            updated_at: "t0",
          })) as Doc<"identities">[];

          // Construct a person whose OTHER aggregates already match `identities` so only primary_handle can trigger a patch!
          const expectedPhones = new Set<string>();
          const expectedEmails = new Set<string>();
          for (const i of identities) {
            if (i.normalized.includes("@")) expectedEmails.add(i.normalized);
            else if (i.normalized && i.kind !== "slack") expectedPhones.add(i.normalized);
          }
          const primaryId = pickPrimaryNameIdentity(identities);
          let expectedAvatar: string | undefined;
          for (const i of identities) {
            if (i.kind === "slack") expectedAvatar ??= i.img_url;
          }

          const person: Doc<"people"> = {
            _id: "person-1" as Id<"people">,
            _creationTime: 1,
            display_name: locked ? "Locked Name" : primaryId?.display_name,
            display_name_locked: locked,
            first_name: locked ? "LockedFirst" : primaryId?.first_name,
            last_name: locked ? "LockedLast" : primaryId?.last_name,
            nickname: locked ? "LockedNick" : primaryId?.nickname,
            primary_handle: initialPrimary,
            normalized_phones: [...expectedPhones],
            normalized_emails: [...expectedEmails],
            identity_count: identities.length,
            message_count: identities.reduce((sum, i) => sum + i.message_count, 0),
            is_self: identities.some((i) => i.is_self),
            avatar_url: expectedAvatar,
            auto_clustered: true,
            created_at: "t0",
            updated_at: "t0",
          };

          const patch = personAggregatePatch(person, identities);
          const ownedInitial = initialPrimary !== undefined && (expectedPhones.has(initialPrimary) || expectedEmails.has(initialPrimary));
          if (initialPrimary !== undefined && !ownedInitial) {
            // 3fd2b0b5: even when all other aggregates already match, unsupported primary_handle MUST emit a clearing patch!
            expect(patch).not.toBeNull();
            expect(patch?.primary_handle).toBeUndefined();
          } else {
            expect(patch).toBeNull();
          }

          const settled: Doc<"people"> = patch ? { ...person, ...patch } : person;
          // Invariant 1: Slack non-email normalized IDs NEVER appear in normalized_phones (ed4e93f3).
          const slackNonEmail = new Set(identities.filter((i) => i.kind === "slack" && !i.normalized.includes("@") && i.normalized).map((i) => i.normalized));
          const nonSlackPhones = new Set(identities.filter((i) => i.kind !== "slack" && !i.normalized.includes("@") && i.normalized).map((i) => i.normalized));
          for (const sid of slackNonEmail) {
            if (!nonSlackPhones.has(sid)) {
              expect(settled.normalized_phones).not.toContain(sid);
            }
          }
          // Invariant 2: primary_handle, if set, MUST belong to normalized_phones U normalized_emails.
          if (settled.primary_handle !== undefined) {
            expect(
              settled.normalized_phones.includes(settled.primary_handle) ||
              settled.normalized_emails.includes(settled.primary_handle),
            ).toBe(true);
          }
          // Invariant 3: locked names are never overwritten.
          if (locked) {
            expect(settled.display_name).toBe("Locked Name");
            expect(settled.first_name).toBe("LockedFirst");
          }
          // Invariant 4: idempotence — re-running personAggregatePatch after applying returns null.
          expect(personAggregatePatch(settled, identities)).toBeNull();
          // Invariant 5: permutation invariance on phones/emails/counts/self.
          const reversedPatch = personAggregatePatch(settled, [...identities].reverse());
          if (reversedPatch) {
            expect(new Set(reversedPatch.normalized_phones)).toEqual(new Set(settled.normalized_phones));
            expect(new Set(reversedPatch.normalized_emails)).toEqual(new Set(settled.normalized_emails));
            expect(reversedPatch.identity_count).toBe(settled.identity_count);
            expect(reversedPatch.message_count).toBe(settled.message_count);
            expect(reversedPatch.is_self).toBe(settled.is_self);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // Bug history: 7be621ee (+ 2a91f2d0) — a different card replaces a shared handle's name whole; same card fills field-by-field; unchanged re-ingest is no-op.
  test("[7be621ee] different cards replace a shared handle's 4-part name atomically without splicing, while the same card never clears omitted fields", async () => {
    const cardFieldsArb = fc.record({
      display_name: optName,
      first_name: optName,
      last_name: optName,
      nickname: optName,
    }).filter((c) => Boolean(c.display_name || c.first_name || c.last_name || c.nickname));

    await fc.assert(
      fc.asyncProperty(cardFieldsArb, cardFieldsArb, async (cardAFields, cardBFields) => {
        const t = convexTest(schema, modules);
        const sharedEmail = "shared@example.test";
        const cardA: ContactCard = {
          ...cardAFields,
          source_contact_id: "CARD_A:ABPerson",
          phones: ["+16195550101"],
          emails: [sharedEmail],
        };
        const cardB: ContactCard = {
          ...cardBFields,
          source_contact_id: "CARD_B:ABPerson",
          phones: ["+16195550102"],
          emails: [sharedEmail],
        };

        await t.run((ctx) => ingestOneCard(ctx, "apple_contact", cardA, false));
        await t.run((ctx) => ingestOneCard(ctx, "apple_contact", cardB, false));

        const afterB = await t.run((ctx) =>
          ctx.db.query("identities").withIndex("by_value", (q) => q.eq("value", sharedEmail)).collect(),
        );
        expect(afterB).toHaveLength(1);
        // Whole-name replacement: NO fields from cardA leaked into cardB's write.
        expect([afterB[0]!.display_name, afterB[0]!.first_name, afterB[0]!.last_name, afterB[0]!.nickname]).toEqual([
          cardB.display_name,
          cardB.first_name,
          cardB.last_name,
          cardB.nickname,
        ]);

        // Re-syncing the SAME card B with omitted fields MUST preserve existing non-blank fields.
        const sparseB: ContactCard = {
          source_contact_id: "CARD_B:ABPerson",
          phones: ["+16195550102"],
          emails: [sharedEmail],
        };
        await t.run((ctx) => ingestOneCard(ctx, "apple_contact", sparseB, false));
        const afterSparseB = await t.run((ctx) =>
          ctx.db.query("identities").withIndex("by_value", (q) => q.eq("value", sharedEmail)).collect(),
        );
        expect([afterSparseB[0]!.display_name, afterSparseB[0]!.first_name, afterSparseB[0]!.last_name, afterSparseB[0]!.nickname]).toEqual([
          cardB.display_name,
          cardB.first_name,
          cardB.last_name,
          cardB.nickname,
        ]);

        // Unchanged re-ingest does not bump updated_at.
        const tsBefore = afterSparseB[0]!.updated_at;
        await t.run((ctx) => ingestOneCard(ctx, "apple_contact", cardB, false));
        const afterNoop = await t.run((ctx) =>
          ctx.db.query("identities").withIndex("by_value", (q) => q.eq("value", sharedEmail)).collect(),
        );
        expect(afterNoop[0]!.updated_at).toBe(tsBefore);
      }),
      { numRuns: 20 },
    );
  });

  // Bug history: 3739329d (movedFrom recompute in ingestOneCard) + 5254a9b5 (link_only never creates) + aeab6539 (removeStaleCardHandle clearPhoto).
  test("[3739329d-movedFrom][5254a9b5][aeab6539] moved identities recompute former owners, link_only never creates people, and removeStaleCardHandle clears photos iff requested", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.array(fc.constantFrom("u1@example.test", "u2@example.test", "+16195550999"), { minLength: 1, maxLength: 3 }),
        async (clearPhoto, unmatchedHandles) => {
          const t = convexTest(schema, modules);

          // 1. 3739329d-movedFrom: seed personA and personB; move identity from personA to personB via ingestOneCard.
          const ids = await t.run(async (ctx) => {
            const a = await ingestOneCard(ctx, "apple_contact", {
              source_contact_id: "A",
              phones: [],
              emails: ["a-stay@example.test", "moving@example.test"],
            }, false);
            const b = await ingestOneCard(ctx, "apple_contact", {
              source_contact_id: "B",
              phones: [],
              emails: ["b-stay@example.test"],
            }, false);
            if (a.outcome !== "created" || b.outcome !== "created") throw new Error("expected created");
            await ctx.db.patch(a.personId, { primary_handle: "moving@example.test", photoHash: "hash-a" });
            await ctx.db.patch(b.personId, { photoHash: "hash-b" });
            // Ingest card B claiming both b-stay (matches personB first) and moving (currently on personA).
            await ingestOneCard(ctx, "apple_contact", {
              source_contact_id: "B",
              phones: [],
              emails: ["b-stay@example.test", "moving@example.test"],
            }, false);
            return { aId: a.personId, bId: b.personId };
          });

          const stateAfterMove = await t.run(async (ctx) => ({
            a: (await ctx.db.get(ids.aId))!,
            b: (await ctx.db.get(ids.bId))!,
            allIds: await ctx.db.query("identities").collect(),
          }));
          // BOTH former owner A and new owner B must have exact fresh aggregates (and A's stale primary_handle cleared!).
          expect(personAggregatePatch(stateAfterMove.a, stateAfterMove.allIds.filter((i) => i.person_id === ids.aId))).toBeNull();
          expect(personAggregatePatch(stateAfterMove.b, stateAfterMove.allIds.filter((i) => i.person_id === ids.bId))).toBeNull();
          expect(stateAfterMove.a.normalized_emails).toEqual(["a-stay@example.test"]);
          expect(stateAfterMove.a.primary_handle).toBeUndefined();
          expect(stateAfterMove.b.normalized_emails.sort()).toEqual(["b-stay@example.test", "moving@example.test"]);

          // 2. 5254a9b5: link_only=true NEVER creates people for disjoint handles.
          const peopleBeforeLinkOnly = await t.run((ctx) => ctx.db.query("people").collect());
          const idsBeforeLinkOnly = await t.run((ctx) => ctx.db.query("identities").collect());
          const batchRes = await t.mutation(internal.identity.ingestContacts.ingestContactsBatch, {
            source: "airtable_human",
            link_only: true,
            contacts: unmatchedHandles.map((h, i) => ({
              display_name: `Unmatched ${i}`,
              phones: h.startsWith("+") ? [h] : [],
              emails: h.includes("@") ? [h] : [],
            })),
          });
          expect(batchRes.peopleCreated).toBe(0);
          expect(batchRes.skippedNoMatch).toBe(unmatchedHandles.length);
          expect(await t.run((ctx) => ctx.db.query("people").collect())).toEqual(peopleBeforeLinkOnly);
          expect(await t.run((ctx) => ctx.db.query("identities").collect())).toEqual(idsBeforeLinkOnly);

          // 3. aeab6539: removeStaleCardHandle removes stale handle from personB, clears photoHash iff clearPhoto=true, leaves personA untouched, and is idempotent.
          const rm1 = await t.mutation(internal.identity.admin.removeStaleCardHandle, {
            handle: "moving@example.test",
            source: "apple_contact",
            sourceContactId: "B",
            clearPhoto,
          });
          expect(rm1.removed).toBe(1);
          const afterRm = await t.run(async (ctx) => ({
            a: (await ctx.db.get(ids.aId))!,
            b: (await ctx.db.get(ids.bId))!,
          }));
          expect(afterRm.a.photoHash).toBe("hash-a");
          expect(afterRm.b.photoHash).toBe(clearPhoto ? undefined : "hash-b");
          expect(afterRm.b.normalized_emails).toEqual(["b-stay@example.test"]);

          // Idempotent second call removes 0 rows.
          const rm2 = await t.mutation(internal.identity.admin.removeStaleCardHandle, {
            handle: "moving@example.test",
            source: "apple_contact",
            sourceContactId: "B",
            clearPhoto,
          });
          expect(rm2.removed).toBe(0);
        },
      ),
      { numRuns: 15 },
    );
  });

  // Bug history: ee532946 — resolver aggregates per-run chat_count and upsertIdentityCandidate SETS (never increments) idempotently.
  test("[ee532946] aggregateIdentityCandidates conserves sighting counts and repeated upsertIdentityCandidate runs are idempotent without inflating chat_count", async () => {
    const sightingArb: fc.Arbitrary<RawIdentityCandidate> = fc.record({
      network: fc.constantFrom("WhatsApp", "iMessage", "Signal"),
      value: fc.constantFrom("+16195550101", "+16195550102", "a@example.test"),
      kind: fc.constantFrom("whatsapp", "imessage", "signal"),
      normalized: fc.constantFrom("+16195550101", "+16195550102", "a@example.test"),
      display_name: optName,
      phone_number: fc.option(fc.constantFrom("+16195550101", "+16195550102"), { nil: undefined }),
      img_url: fc.option(fc.constantFrom("https://img.test/1"), { nil: undefined }),
      is_self: fc.boolean(),
      source: fc.constant("participant"),
      last_seen_at: fc.option(fc.constantFrom("2026-07-01T00:00:00Z", "2026-07-02T00:00:00Z", "2026-07-03T00:00:00Z"), { nil: undefined }),
    });

    await fc.assert(
      fc.asyncProperty(
        fc.array(sightingArb, { minLength: 1, maxLength: 14 }),
        async (raws) => {
          const aggregated = aggregateIdentityCandidates(raws);
          // Conservation law: sum of per-key chat_counts equals total raw sightings.
          expect(aggregated.reduce((sum, c) => sum + c.chat_count, 0)).toBe(raws.length);
          // Uniqueness: one aggregated candidate per (network, value).
          expect(new Set(aggregated.map((c) => `${c.network}:${c.value}`)).size).toBe(aggregated.length);

          const t = convexTest(schema, modules);
          // Run 1: inserts every candidate with exact run chat_count.
          const run1 = await t.run(async (ctx) => {
            const outcomes = [];
            for (const c of aggregated) outcomes.push(await upsertIdentityCandidate(ctx, c));
            return outcomes;
          });
          expect(run1.every((o) => o === "inserted")).toBe(true);
          const afterRun1 = await t.run((ctx) => ctx.db.query("identities").collect());

          // Run 2 (identical data): MUST return "unchanged" for every candidate and leave chat_count & updated_at untouched!
          const run2 = await t.run(async (ctx) => {
            const outcomes = [];
            for (const c of aggregated) outcomes.push(await upsertIdentityCandidate(ctx, c));
            return outcomes;
          });
          expect(run2.every((o) => o === "unchanged")).toBe(true);
          const afterRun2 = await t.run((ctx) => ctx.db.query("identities").collect());
          expect(afterRun2).toEqual(afterRun1);

          // Run 3 (shrunk sightings — first half only): chat_count MUST decrease when appearances drop!
          const shrunk = aggregateIdentityCandidates(raws.slice(0, Math.max(1, Math.floor(raws.length / 2))));
          await t.run(async (ctx) => {
            for (const c of shrunk) await upsertIdentityCandidate(ctx, c);
          });
          const afterRun3 = await t.run((ctx) => ctx.db.query("identities").collect());
          for (const c of shrunk) {
            const row = afterRun3.find((r) => r.network === c.network && r.value === c.value)!;
            expect(row.chat_count).toBe(c.chat_count);
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  // Bug history: cadd8b65 — HTTP contacts ingest sub-batches into chunks <= 50 and strips/excludes contact avatars (img_url).
  test("[cadd8b65] POST /identity/ingest-contacts sub-batches into chunks of at most 50 and rejects/never stores img_url", async () => {
    vi.stubEnv("APPLE_CONTACTS_INGEST_SECRET", "test-secret");
    // 1. Sub-batching invariant: every mutation call gets <= 50 cards and totals equal exact sums.
    const handler = (handleIngestContacts as unknown as {
      _handler: (
        ctx: { runMutation: (ref: unknown, args: { source: string; contacts: unknown[] }) => Promise<{ peopleCreated: number; peopleReused: number; identitiesWritten: number; skippedNoHandles: number }> },
        req: Request,
      ) => Promise<Response>;
    })._handler;

    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 165 }), async (count) => {
        const batchSizes: number[] = [];
        const contacts = Array.from({ length: count }, (_, i) => ({
          display_name: `P${i}`,
          phones: [`+1619555${String(1000 + i).slice(-4)}`],
          emails: [],
        }));
        const req = new Request("https://test.convex.site/identity/ingest-contacts", {
          method: "POST",
          headers: { Authorization: "Bearer test-secret", "Content-Type": "application/json" },
          body: JSON.stringify({ source: "apple_contact", contacts }),
        });
        const resp = await handler(
          {
            runMutation: async (_ref, args) => {
              batchSizes.push(args.contacts.length);
              return {
                peopleCreated: args.contacts.length,
                peopleReused: 0,
                identitiesWritten: args.contacts.length,
                skippedNoHandles: 0,
              };
            },
          },
          req,
        );
        expect(resp.status).toBe(200);
        expect(batchSizes.every((size) => size >= 1 && size <= 50)).toBe(true);
        expect(batchSizes.reduce((a, b) => a + b, 0)).toBe(count);
        expect(batchSizes.length).toBe(Math.ceil(count / 50));
        expect(await resp.json()).toEqual({
          ok: true,
          peopleCreated: count,
          peopleReused: 0,
          identitiesWritten: count,
          skippedNoHandles: 0,
        });
      }),
      { numRuns: 25 },
    );

    // 2. End-to-end validator invariant: contactCard rejects img_url so raw avatar bytes never land in Convex.
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 60 }),
        async (avatarPayload) => {
          const t = convexTest(schema, modules);
          await expect(
            t.mutation(internal.identity.ingestContacts.ingestContactsBatch, {
              source: "apple_contact",
              contacts: [
                {
                  display_name: "Avatar Test",
                  img_url: avatarPayload,
                  phones: ["+16195559999"],
                  emails: [],
                } as unknown as ContactCard,
              ],
            }),
          ).rejects.toThrow();
        },
      ),
      { numRuns: 10 },
    );
  });
});
