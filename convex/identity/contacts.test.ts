import { convexTest, type TestConvex } from "convex-test";
import { beforeEach, describe, expect, test } from "vitest";

import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import {
  addHandleRef,
  linkEventRef,
  markNotDuplicateRef,
  mergePeopleRef,
  setNotesRef,
  setPrimaryHandleRef,
  TEST_KEY,
} from "./testRefs.vitest";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);

beforeEach(() => {
  process.env.IMSG_IDENTITY_KEY = TEST_KEY;
});

type Seed = { name?: string; phone?: string; email?: string; org?: string; priority?: number; favorite?: boolean; notes?: string };

async function seed(t: TestConvex<typeof schema>, s: Seed): Promise<Id<"people">> {
  const now = new Date().toISOString();
  return t.run(async (ctx) => {
    const personId = await ctx.db.insert("people", {
      display_name: s.name,
      organization: s.org,
      priority: s.priority,
      is_favorite: s.favorite,
      notes: s.notes,
      normalized_phones: s.phone ? [s.phone] : [],
      normalized_emails: s.email ? [s.email] : [],
      identity_count: 0,
      message_count: 0,
      is_self: false,
      auto_clustered: true,
      created_at: now,
      updated_at: now,
    });
    for (const [kind, value] of [["phone", s.phone], ["email", s.email]] as const) {
      if (!value) continue;
      await ctx.db.insert("identities", {
        person_id: personId, kind, value, normalized: value, display_name: s.name,
        message_count: kind === "phone" ? 10 : 2, chat_count: 1, is_self: false, source: "apple_contact",
        created_at: now, updated_at: now,
      });
    }
    return personId;
  });
}

describe("setPrimaryHandle", () => {
  test("stores the normalized handle", async () => {
    const t = convexTest(schema, modules);
    const id = await seed(t, { name: "Tracy", phone: "+15550142298", email: "tracy@x.example" });
    await t.mutation(setPrimaryHandleRef, { key: TEST_KEY, personId: id, handle: "Tracy@X.example" });
    expect((await t.run((ctx) => ctx.db.get(id)))?.primary_handle).toBe("tracy@x.example");
  });

  test("refuses a handle the person doesn't have", async () => {
    const t = convexTest(schema, modules);
    const id = await seed(t, { name: "Tracy", phone: "+15550142298" });
    await expect(t.mutation(setPrimaryHandleRef, { key: TEST_KEY, personId: id, handle: "+15550000000" }))
      .rejects.toThrow("doesn't belong");
  });

  test("rejects an unauthenticated caller", async () => {
    const t = convexTest(schema, modules);
    const id = await seed(t, { name: "Tracy", phone: "+15550142298" });
    await expect(t.mutation(setPrimaryHandleRef, { key: "wrong", personId: id, handle: "+15550142298" })).rejects.toThrow();
  });
});

describe("addHandle", () => {
  test("adds a new phone and recomputes the person's handles", async () => {
    const t = convexTest(schema, modules);
    const id = await seed(t, { name: "Rae", phone: "+15550100000" });
    await t.mutation(addHandleRef, { key: TEST_KEY, personId: id, handle: "(555) 017-6620" });
    const person = await t.run((ctx) => ctx.db.get(id));
    expect(person?.normalized_phones.sort()).toEqual(["+15550100000", "+15550176620"]);
  });

  test("refuses a handle owned by another live person", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, { name: "A", phone: "+15550100001" });
    await seed(t, { name: "B", phone: "+15550100002" });
    await expect(t.mutation(addHandleRef, { key: TEST_KEY, personId: a, handle: "+15550100002" }))
      .rejects.toThrow("another contact");
  });
});

describe("mergePeople", () => {
  test("moves identities, tags and events to the kept person and tombstones the other", async () => {
    const t = convexTest(schema, modules);
    const keep = await seed(t, { name: "Dani Okafor", phone: "+15550113390", org: "Okafor Studio", priority: 3 });
    const gone = await seed(t, { name: "Dani O", phone: "+15550190042", priority: 2, favorite: true, notes: "Met at load-in" });
    await t.run(async (ctx) => {
      const now = new Date().toISOString();
      await ctx.db.insert("tags", { person_id: keep, tag: "design", created_at: now });
      await ctx.db.insert("tags", { person_id: gone, tag: "design", created_at: now });
      await ctx.db.insert("tags", { person_id: gone, tag: "showcase", created_at: now });
    });
    await t.mutation(linkEventRef, { key: TEST_KEY, personId: gone, airtable_event_id: "evt1", event_name: "Showcase" });
    await t.run((ctx) => ctx.db.patch(gone, { primary_handle: "+15550190042" }));

    await t.mutation(mergePeopleRef, { key: TEST_KEY, keepId: keep, mergeId: gone });

    const [kept, tomb, tags, events] = await t.run(async (ctx) => [
      await ctx.db.get(keep),
      await ctx.db.get(gone),
      (await ctx.db.query("tags").withIndex("by_person", (q) => q.eq("person_id", keep)).collect()).map((r) => r.tag).sort(),
      await ctx.db.query("event_links").withIndex("by_person", (q) => q.eq("person_id", keep)).collect(),
    ] as const);
    expect(kept?.display_name).toBe("Dani Okafor");
    expect(kept?.organization).toBe("Okafor Studio");
    expect(kept?.normalized_phones.sort()).toEqual(["+15550113390", "+15550190042"]);
    expect(kept?.message_count).toBe(20);
    expect(kept?.priority).toBe(2);
    expect(kept?.is_favorite).toBe(true);
    expect(kept?.notes).toBe("Met at load-in");
    expect(kept?.primary_handle).toBe("+15550190042");
    expect(tags).toEqual(["design", "showcase"]);
    expect(events).toHaveLength(1);
    expect(tomb?.merged_into).toBe(keep);
    expect(tomb?.normalized_phones).toEqual([]);
  });

  test("refuses to merge a person into itself", async () => {
    const t = convexTest(schema, modules);
    const id = await seed(t, { name: "Solo", phone: "+15550100009" });
    await expect(t.mutation(mergePeopleRef, { key: TEST_KEY, keepId: id, mergeId: id })).rejects.toThrow();
  });

  test("preserves photoStorageId and photoHash from the merged contact when the kept contact has none", async () => {
    const t = convexTest(schema, modules);
    const keep = await seed(t, { name: "Sam Keep", phone: "+15550100010" });
    const gone = await seed(t, { name: "Sam Photo", phone: "+15550100011" });
    const photoStorageId = await t.run((ctx) => ctx.storage.store(new Blob(["jpg"], { type: "image/jpeg" })));
    await t.run((ctx) => ctx.db.patch(gone, { photoStorageId, photoHash: "hash-abc" }));
    await t.mutation(mergePeopleRef, { key: TEST_KEY, keepId: keep, mergeId: gone });
    const kept = await t.run((ctx) => ctx.db.get(keep));
    expect(kept?.photoStorageId).toBe(photoStorageId);
    expect(kept?.photoHash).toBe("hash-abc");
  });

  test("unions not_duplicate_of across peers, preserves vault_entity, inherits name onto unnamed keep, and compresses merged_into chains", async () => {
    const t = convexTest(schema, modules);
    const unnamedKeep = await seed(t, { phone: "+15550100020" });
    const mid = await seed(t, { name: "Jordan Reed", phone: "+15550100021" });
    const leaf = await seed(t, { name: "Jordan Old", phone: "+15550100022" });
    const peer = await seed(t, { name: "Other Jordan", phone: "+15550100023" });

    await t.run((ctx) => ctx.db.patch(mid, { vault_entity: "Entities/people/Jordan Reed.md" }));
    await t.mutation(mergePeopleRef, { key: TEST_KEY, keepId: mid, mergeId: leaf });
    await t.mutation(markNotDuplicateRef, { key: TEST_KEY, personId: mid, otherId: peer });
    await t.mutation(mergePeopleRef, { key: TEST_KEY, keepId: unnamedKeep, mergeId: mid });

    const [kept, leafRow, peerRow] = await t.run(async (ctx) => [
      await ctx.db.get(unnamedKeep),
      await ctx.db.get(leaf),
      await ctx.db.get(peer),
    ] as const);
    expect(kept?.display_name).toBe("Jordan Reed");
    expect(kept?.display_name_locked).toBeFalsy();
    expect(kept?.vault_entity).toBe("Entities/people/Jordan Reed.md");
    expect(kept?.not_duplicate_of).toEqual([peer]);
    expect(peerRow?.not_duplicate_of).toEqual([unnamedKeep]);
    expect(leafRow?.merged_into).toBe(unnamedKeep);

    await expect(
      t.mutation(markNotDuplicateRef, { key: TEST_KEY, personId: mid, otherId: peer }),
    ).rejects.toThrow("Person not found");
  });

  test("preserves a manually locked name from merged contact onto an unnamed keep and migrates person summary", async () => {
    const t = convexTest(schema, modules);
    const unnamedKeep = await seed(t, { phone: "+15550100030" });
    const gone = await seed(t, { name: "Original", phone: "+15550100031" });
    const summary = { text: "Summary text.", points: ["One"], model: "haiku", generatedAt: 1, basedOnAt: 100 };
    await t.run(async (ctx) => {
      await ctx.db.patch(gone, { display_name: "Custom Name", display_name_locked: true });
      await ctx.db.insert("comma_person_summaries", { personId: gone, summary });
    });
    await t.mutation(mergePeopleRef, { key: TEST_KEY, keepId: unnamedKeep, mergeId: gone });
    const [kept, keptSummary, goneSummary] = await t.run(async (ctx) => [
      await ctx.db.get(unnamedKeep),
      await ctx.db.query("comma_person_summaries").withIndex("by_personId", (q) => q.eq("personId", unnamedKeep)).unique(),
      await ctx.db.query("comma_person_summaries").withIndex("by_personId", (q) => q.eq("personId", gone)).unique(),
    ] as const);
    expect(kept?.display_name).toBe("Custom Name");
    expect(kept?.display_name_locked).toBe(true);
    expect(keptSummary?.summary).toEqual(summary);
    expect(goneSummary).toBeNull();
  });
});

describe("markNotDuplicate", () => {
  test("records the pair on both people, once", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, { name: "Dani Okafor", phone: "+15550100011" });
    const b = await seed(t, { name: "Dani Okafor", phone: "+15550100012" });
    await t.mutation(markNotDuplicateRef, { key: TEST_KEY, personId: a, otherId: b });
    await t.mutation(markNotDuplicateRef, { key: TEST_KEY, personId: b, otherId: a });
    const [pa, pb] = await t.run(async (ctx) => [await ctx.db.get(a), await ctx.db.get(b)] as const);
    expect(pa?.not_duplicate_of).toEqual([b]);
    expect(pb?.not_duplicate_of).toEqual([a]);
  });
});

describe("setNotes", () => {
  test("sets, stamps and clears notes", async () => {
    const t = convexTest(schema, modules);
    const id = await seed(t, { name: "Tracy", phone: "+15550142298" });
    await t.mutation(setNotesRef, { key: TEST_KEY, personId: id, notes: "  Runs the showcase.  " });
    let person = await t.run((ctx) => ctx.db.get(id));
    expect(person?.notes).toBe("Runs the showcase.");
    expect(person?.notes_updated_at).toBeTruthy();
    await t.mutation(setNotesRef, { key: TEST_KEY, personId: id, notes: " " });
    person = await t.run((ctx) => ctx.db.get(id));
    expect(person?.notes).toBeUndefined();
  });
});
