import { makeFunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import fc from "fast-check";
import { afterEach, describe, expect, test, vi } from "vitest";

import { countReads } from "../readCounter.vitest";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { aufToken, type AufLane } from "./aufConvex";
import { RECORD_ID } from "./canonicalContacts";
import { ingestOneCard } from "./ingestContacts";
import { nameTerms } from "./names";
import { deriveNormalized } from "./normalize";
import {
  addHandleRef,
  addPersonFromAirtableRef,
  createPersonRef,
  listPeopleRef,
  markNotDuplicateRef,
  mergePeopleRef,
  nameDirectoryRef,
  setPrimaryHandleRef,
  TEST_KEY,
  whoIsRef,
} from "./testRefs.vitest";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);
const listPeopleOptionalKeyRef = makeFunctionReference<"query", { key?: string }>("identity/queries:listPeople");

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Identity mutations, queries, auth, and normalization property tests", () => {
  // Bug history: ca206c63 — requireIdentityAccess accepts IMSG_SERVER_SECRET or IMSG_IDENTITY_KEY and fails closed otherwise.
  test("[ca206c63] requireIdentityAccess accepts matching server secret or legacy key, never empty env, and rejects all mismatches", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(fc.stringMatching(/^[a-zA-Z0-9_-]{4,16}$/), { nil: "" }),
        fc.option(fc.stringMatching(/^[a-zA-Z0-9_-]{4,16}$/), { nil: "" }),
        fc.constantFrom<"server" | "legacy" | "wrong" | "empty" | "omitted">("server", "legacy", "wrong", "empty", "omitted"),
        async (serverSecret, legacyKey, mode) => {
          vi.stubEnv("IMSG_SERVER_SECRET", serverSecret);
          vi.stubEnv("IMSG_IDENTITY_KEY", legacyKey);
          const t = convexTest(schema, modules);
          const key =
            mode === "server"
              ? serverSecret
              : mode === "legacy"
                ? legacyKey
                : mode === "wrong"
                  ? `${serverSecret}-wrong-${legacyKey}`
                  : mode === "empty"
                    ? ""
                    : undefined;
          const shouldAllow =
            key !== undefined &&
            key.length > 0 &&
            ((serverSecret.length > 0 && key === serverSecret) ||
              (legacyKey.length > 0 && key === legacyKey));
          if (shouldAllow) {
            await expect(t.query(listPeopleOptionalKeyRef, { key })).resolves.toEqual([]);
          } else {
            await expect(t.query(listPeopleOptionalKeyRef, key === undefined ? {} : { key })).rejects.toThrow();
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  // Bug history: 9ce55dbd — listPeople and nameDirectory read CRM in O(1) queries (<= 3) and match per-person whoIs tags/events.
  test("[9ce55dbd] listPeople and nameDirectory execute O(1) DB queries regardless of directory size and match whoIs CRM projections", async () => {
    vi.stubEnv("IMSG_SERVER_SECRET", TEST_KEY);
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 12 }),
        fc.array(fc.constantFrom("vip", "artist", "crew", "promoter"), { minLength: 0, maxLength: 4 }),
        async (peopleCount, sampleTags) => {
          const t = convexTest(schema, modules);
          const uniqueTags = [...new Set(sampleTags)];
          await t.run(async (ctx) => {
            // Seed a chat tag (must NOT leak into any person's tags!).
            await ctx.db.insert("tags", { chat_guid: "iMessage;+;group-1", tag: "chat-only", created_at: "t0" });
            for (let i = 0; i < peopleCount; i++) {
              const email = `p${i}@example.test`;
              const res = await ingestOneCard(
                ctx,
                "apple_contact",
                { display_name: `Person ${String(i).padStart(2, "0")}`, phones: [], emails: [email] },
                false,
              );
              if (res.outcome !== "created") throw new Error("expected created");
              for (const tag of uniqueTags) {
                if ((i + tag.length) % 2 === 0) {
                  await ctx.db.insert("tags", { person_id: res.personId, tag, created_at: "t0" });
                }
              }
              if (i % 2 === 0) {
                await ctx.db.insert("event_links", {
                  person_id: res.personId,
                  airtable_event_id: `recEV${i}`,
                  event_name: `Event ${i}`,
                  created_at: "t0",
                });
              }
            }
          });

          const listMeasured = await countReads(() => t.query(listPeopleRef, { key: TEST_KEY }));
          expect(listMeasured.errors).toBe(0);
          // Single-pass invariant: people + tags + event_links = exactly 3 queries regardless of peopleCount!
          expect(listMeasured.queries).toBeLessThanOrEqual(3);

          const dirMeasured = await countReads(() => t.query(nameDirectoryRef, { key: TEST_KEY }));
          expect(dirMeasured.errors).toBe(0);
          expect(dirMeasured.queries).toBeLessThanOrEqual(3);

          const listed = listMeasured.result as Array<{
            normalized_emails: string[];
            tags: string[];
            events: { id: string; name: string }[];
          }>;
          expect(listed).toHaveLength(peopleCount);

          // Spot-check oracle parity against whoIs for first and last person.
          for (const entry of [listed[0]!, listed[listed.length - 1]!]) {
            const who = (await t.query(whoIsRef, { key: TEST_KEY, handle: entry.normalized_emails[0]! })) as {
              found: true;
              tags: string[];
              events: { id: string; name: string }[];
            };
            expect(entry.tags).toEqual(who.tags);
            expect(entry.tags).not.toContain("chat-only");
            expect(entry.events.map((e) => e.id)).toEqual(who.events.map((e) => e.id));
          }
        },
      ),
      { numRuns: 10 },
    );
  });

  // Bug history: 1340e096 — addPersonFromAirtable threads first_name and last_name through to person and identity immediately.
  test("[1340e096] addPersonFromAirtable persists first_name and last_name immediately alongside airtable_human_id", async () => {
    vi.stubEnv("IMSG_SERVER_SECRET", TEST_KEY);
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[A-Z][a-z]{2,8}$/),
        fc.stringMatching(/^[A-Z][a-z]{2,8}$/),
        fc.stringMatching(/^[a-z]{3,8}$/),
        async (first, last, slug) => {
          const t = convexTest(schema, modules);
          const recordId = `rec${slug.padEnd(14, "0")}`;
          const email = `${slug}@example.test`;
          const { personId } = (await t.mutation(addPersonFromAirtableRef, {
            key: TEST_KEY,
            record_id: recordId,
            display_name: `${first} ${last}`,
            first_name: first,
            last_name: last,
            email,
          })) as { personId: string };
          const state = await t.run(async (ctx) => ({
            person: await ctx.db.query("people").collect(),
            identities: await ctx.db.query("identities").collect(),
          }));
          expect(state.person).toHaveLength(1);
          expect(state.person[0]!._id).toBe(personId);
          expect(state.person[0]!.first_name).toBe(first);
          expect(state.person[0]!.last_name).toBe(last);
          expect(state.person[0]!.airtable_human_id).toBe(recordId);
          expect(state.identities[0]!.first_name).toBe(first);
          expect(state.identities[0]!.last_name).toBe(last);
        },
      ),
      { numRuns: 20 },
    );
  });

  // Bug history: 18fb1048 — whoIs and createPerson collect all by_normalized rows past arbitrary leading unresolved orphans, apply+lock name on dedupe, and link orphans on create.
  test("[18fb1048] whoIs and createPerson resolve past arbitrary leading unresolved orphan rows without creating duplicates", async () => {
    vi.stubEnv("IMSG_SERVER_SECRET", TEST_KEY);
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        fc.boolean(),
        fc.stringMatching(/^[A-Z][a-z]{2,10}$/),
        async (orphanCount, hasResolvedPerson, typedName) => {
          const t = convexTest(schema, modules);
          const handle = "+16195550199";
          let existingId: string | null = null;
          await t.run(async (ctx) => {
            // Insert leading unresolved orphan rows BEFORE any resolved row so `.first()` would land on an orphan!
            for (let i = 0; i < orphanCount; i++) {
              await ctx.db.insert("identities", {
                person_id: undefined,
                kind: "whatsapp",
                network: `net-${i}`,
                value: handle,
                normalized: handle,
                source: "participant",
                message_count: 0,
                chat_count: 1,
                is_self: false,
                created_at: "t0",
                updated_at: "t0",
              });
            }
            if (hasResolvedPerson) {
              const created = await ingestOneCard(
                ctx,
                "apple_contact",
                { display_name: "Original Name", phones: [handle], emails: [] },
                false,
              );
              if (created.outcome !== "created") throw new Error("expected created");
              existingId = created.personId;
            }
          });

          const who = (await t.query(whoIsRef, { key: TEST_KEY, handle })) as { found: boolean; person?: { _id: string } };
          if (hasResolvedPerson) {
            expect(who.found).toBe(true);
            expect(who.person?._id).toBe(existingId);

            // createPerson MUST dedupe to existingId AND apply+lock typedName!
            const res = (await t.mutation(createPersonRef, {
              key: TEST_KEY,
              handle,
              display_name: typedName,
            })) as { created: boolean; personId: string };
            expect(res).toEqual({ created: false, personId: existingId });
            const people = await t.run((ctx) => ctx.db.query("people").collect());
            expect(people).toHaveLength(1);
            expect(people[0]!.display_name).toBe(typedName);
            expect(people[0]!.display_name_locked).toBe(true);
          } else {
            expect(who.found).toBe(false);

            // createPerson creates 1 person and links EVERY leading orphan row to it!
            const res = (await t.mutation(createPersonRef, {
              key: TEST_KEY,
              handle,
              display_name: typedName,
            })) as { created: boolean; personId: string };
            expect(res.created).toBe(true);
            const allIds = await t.run((ctx) => ctx.db.query("identities").collect());
            expect(allIds.every((i) => i.person_id === res.personId)).toBe(true);
            expect(allIds.length).toBe(orphanCount + 1);
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  // Bug history: c3263b44 — RECORD_ID accepts both legacy Airtable rec... IDs and native Convex 20-40 char [0-9a-z_] IDs while rejecting malformed IDs.
  test("[c3263b44] RECORD_ID accepts all Airtable rec IDs and 20-40 char native Convex IDs and rejects invalid shapes", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.stringMatching(/^rec[A-Za-z0-9]{1,30}$/).map((id) => ({ id, valid: true })),
          fc.stringMatching(/^[0-9a-z_]{20,40}$/).map((id) => ({ id, valid: true })),
          fc.oneof(
            fc.stringMatching(/^[0-9a-z_]{1,19}$/).filter((s) => !s.startsWith("rec")),
            fc.stringMatching(/^[0-9a-z_]{41,50}$/).filter((s) => !s.startsWith("rec")),
            fc.stringMatching(/^[A-Z]{20,30}$/),
            fc.constantFrom("", "rec", "rec bad", "../etc/passwd", "k175abc-with-dash-123456"),
          ).map((id) => ({ id, valid: false })),
        ),
        ({ id, valid }) => {
          expect(RECORD_ID.test(id)).toBe(valid);
        },
      ),
      { numRuns: 150 },
    );
  });

  // Bug history: d47c7db6 — aufToken embeds the RSA key's RFC 7638 JWK thumbprint as `kid` in the JWT header and verifies cleanly for every lane and timestamp.
  test("[d47c7db6] aufToken carries the exact RFC 7638 kid thumbprint, verifies with the public key, and sets 60s expiry", async () => {
    const pair = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    );
    const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;
    const { n, e } = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify({ e, kty: "RSA", n }))));
    const expectedKid = btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<AufLane>("comma-guest-list", "comma-identity-read"),
        fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 }),
        async (lane, now) => {
          const token = await aufToken(pem, lane, now);
          const parts = token.split(".");
          expect(parts).toHaveLength(3);
          const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
          const header = JSON.parse(new TextDecoder().decode(fromB64url(headerB64))) as { alg: string; typ: string; kid?: string };
          const payload = JSON.parse(new TextDecoder().decode(fromB64url(payloadB64))) as {
            iss: string;
            aud: string;
            sub: string;
            iat: number;
            exp: number;
          };
          expect(header).toEqual({ alg: "RS256", typ: "JWT", kid: expectedKid });
          expect(payload).toEqual({
            iss: "https://auf.network/comma",
            aud: "auf-comma",
            sub: lane,
            iat: Math.floor(now / 1000),
            exp: Math.floor(now / 1000) + 60,
          });
          const verified = await crypto.subtle.verify(
            "RSASSA-PKCS1-v1_5",
            pair.publicKey,
            fromB64url(sigB64),
            new TextEncoder().encode(`${headerB64}.${payloadB64}`),
          );
          expect(verified).toBe(true);
        },
      ),
      { numRuns: 20 },
    );
  });

  test("mergePeople commutative fields, markNotDuplicate symmetry/idempotence, addHandle ownership guard, and normalize idempotence", async () => {
    vi.stubEnv("IMSG_SERVER_SECRET", TEST_KEY);

    // 1. Pure normalization and nameTerms invariants.
    fc.assert(
      fc.property(
        fc.constantFrom("+1 (619) 555-0101", "619-555-0102", "  Alice@Example.COM ", "not-a-handle"),
        fc.option(fc.constantFrom("Alice", "  Bob  ", ""), { nil: undefined }),
        fc.option(fc.constantFrom("Smith", "  Jones "), { nil: undefined }),
        fc.option(fc.constantFrom("Ali", "Bob"), { nil: undefined }),
        (raw, first, last, nick) => {
          const firstPass = deriveNormalized(raw, undefined);
          if (firstPass.normalized) {
            const secondPass = deriveNormalized(firstPass.normalized, undefined);
            expect(secondPass.normalized).toBe(firstPass.normalized);
          }
          const terms = nameTerms({ display_name: first, first_name: first, last_name: last, nickname: nick });
          expect(new Set(terms).size).toBe(terms.length);
          for (const term of terms) {
            expect(term).toBe(term.trim().toLowerCase());
            expect(term.length).toBeGreaterThan(0);
          }
        },
      ),
      { numRuns: 80 },
    );

    // 2. mergePeople commutativity on set-union & min-priority fields, plus markNotDuplicate symmetry & addHandle ownership guard.
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          favA: fc.boolean(),
          favB: fc.boolean(),
          prioA: fc.option(fc.integer({ min: 1, max: 5 }), { nil: undefined }),
          prioB: fc.option(fc.integer({ min: 1, max: 5 }), { nil: undefined }),
          tagsA: fc.array(fc.constantFrom("vip", "dj", "crew"), { minLength: 0, maxLength: 3 }),
          tagsB: fc.array(fc.constantFrom("vip", "dj", "promoter"), { minLength: 0, maxLength: 3 }),
        }),
        async ({ favA, favB, prioA, prioB, tagsA, tagsB }) => {
          const runMerge = async (order: "AB" | "BA") => {
            const t = convexTest(schema, modules);
            const { idA, idB } = await t.run(async (ctx) => {
              const a = await ingestOneCard(ctx, "apple_contact", { display_name: "Alpha", phones: ["+16195550101"], emails: ["a@example.test"] }, false);
              const b = await ingestOneCard(ctx, "apple_contact", { display_name: "Beta", phones: ["+16195550102"], emails: ["b@example.test"] }, false);
              if (a.outcome !== "created" || b.outcome !== "created") throw new Error("expected created");
              await ctx.db.patch(a.personId, { is_favorite: favA || undefined, priority: prioA });
              await ctx.db.patch(b.personId, { is_favorite: favB || undefined, priority: prioB });
              for (const tag of new Set(tagsA)) await ctx.db.insert("tags", { person_id: a.personId, tag, created_at: "t0" });
              for (const tag of new Set(tagsB)) await ctx.db.insert("tags", { person_id: b.personId, tag, created_at: "t0" });
              return { idA: a.personId, idB: b.personId };
            });

            // Check addHandle refuses stealing B's handle onto A, and setPrimaryHandle refuses unowned handle.
            await expect(t.mutation(addHandleRef, { key: TEST_KEY, personId: idA, handle: "b@example.test" })).rejects.toThrow("another contact");
            await expect(t.mutation(setPrimaryHandleRef, { key: TEST_KEY, personId: idA, handle: "b@example.test" })).rejects.toThrow("doesn't belong");

            // Check markNotDuplicate symmetry and idempotence before merging.
            await t.mutation(markNotDuplicateRef, { key: TEST_KEY, personId: idA, otherId: idB });
            await t.mutation(markNotDuplicateRef, { key: TEST_KEY, personId: idB, otherId: idA });
            const pair = await t.run(async (ctx) => ({ a: (await ctx.db.get(idA))!, b: (await ctx.db.get(idB))! }));
            expect(pair.a.not_duplicate_of).toEqual([idB]);
            expect(pair.b.not_duplicate_of).toEqual([idA]);

            // Self-merge always rejects.
            await expect(t.mutation(mergePeopleRef, { key: TEST_KEY, keepId: idA, mergeId: idA })).rejects.toThrow("different contacts");

            const keepId = order === "AB" ? idA : idB;
            const mergeId = order === "AB" ? idB : idA;
            await t.mutation(mergePeopleRef, { key: TEST_KEY, keepId, mergeId });
            // Double-merge rejects.
            await expect(t.mutation(mergePeopleRef, { key: TEST_KEY, keepId, mergeId })).rejects.toThrow("Person not found");

            return t.run(async (ctx) => {
              const kept = (await ctx.db.get(keepId))!;
              const gone = (await ctx.db.get(mergeId))!;
              const tags = (await ctx.db.query("tags").withIndex("by_person", (q) => q.eq("person_id", keepId)).collect()).map((r) => r.tag).sort();
              return {
                phones: [...kept.normalized_phones].sort(),
                emails: [...kept.normalized_emails].sort(),
                tags,
                is_favorite: Boolean(kept.is_favorite),
                priority: kept.priority,
                identity_count: kept.identity_count,
                goneMergedInto: gone.merged_into === keepId,
                goneIdentityCount: gone.identity_count,
                notDupStillHasGone: (kept.not_duplicate_of ?? []).includes(mergeId),
              };
            });
          };

          const ab = await runMerge("AB");
          const ba = await runMerge("BA");
          expect(ab).toEqual(ba);
          expect(ab.goneMergedInto).toBe(true);
          expect(ab.goneIdentityCount).toBe(0);
          expect(ab.notDupStillHasGone).toBe(false);
        },
      ),
      { numRuns: 12 },
    );
  });
});
