import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../_generated/api";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { migratePersonTagsRef, migratePriorityToNumericRef, rederiveLockedStructuredNamesRef } from "./testRefs.vitest";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);

describe("retired identity migrations", () => {
  test.each([
    ["migratePriorityToNumeric", migratePriorityToNumericRef],
    ["migratePersonTags", migratePersonTagsRef],
    ["rederiveLockedStructuredNames", rederiveLockedStructuredNamesRef],
  ] as const)("%s rejects with retiredByReap39", async (name, ref) => {
    const t = convexTest(schema, modules);
    await expect(t.mutation(ref, {})).rejects.toThrow(`retiredByReap39: identity/admin:${name}`);
  });
});

describe("deletePersonByHandle", () => {
  test("ignores blank handles, skips orphan rows to find the live person, and cleans up tags, event links, and merged_into pointers", async () => {
    const t = convexTest(schema, modules);
    const { personId, tombId } = await t.run(async (ctx) => {
      const now = "2026-01-01T00:00:00Z";
      const personId = await ctx.db.insert("people", {
        display_name: "Delete Me",
        normalized_phones: [],
        normalized_emails: ["5551234567@vtext.com"],
        identity_count: 1,
        message_count: 0,
        is_self: false,
        auto_clustered: false,
        created_at: now,
        updated_at: now,
      });
      const tombId = await ctx.db.insert("people", {
        display_name: "Old Tomb",
        merged_into: personId,
        normalized_phones: [],
        normalized_emails: [],
        identity_count: 0,
        message_count: 0,
        is_self: false,
        auto_clustered: false,
        created_at: now,
        updated_at: now,
      });
      await ctx.db.insert("identities", {
        kind: "email",
        value: "5551234567@vtext.com",
        normalized: "5551234567@vtext.com",
        source: "gmail",
        message_count: 0,
        chat_count: 0,
        is_self: false,
        created_at: now,
        updated_at: now,
      });
      await ctx.db.insert("identities", {
        person_id: personId,
        kind: "email",
        value: "5551234567@vtext.com",
        normalized: "5551234567@vtext.com",
        source: "manual",
        message_count: 0,
        chat_count: 0,
        is_self: false,
        created_at: now,
        updated_at: now,
      });
      await ctx.db.insert("identities", {
        person_id: personId,
        kind: "phone",
        value: "12345",
        normalized: "",
        source: "manual",
        message_count: 0,
        chat_count: 0,
        is_self: false,
        created_at: now,
        updated_at: now,
      });
      await ctx.db.insert("tags", { person_id: personId, tag: "vip", created_at: now });
      await ctx.db.insert("event_links", { person_id: personId, airtable_event_id: "evt1", event_name: "Show", created_at: now });
      return { personId, tombId };
    });

    expect(await t.mutation(internal.identity.admin.deletePersonByHandle, { handle: "   " }))
      .toEqual({ deleted: false, reason: "no person for handle" });

    const res = await t.mutation(internal.identity.admin.deletePersonByHandle, { handle: "5551234567@vtext.com" });
    expect(res).toEqual({ deleted: true, personId, identitiesDeleted: 2 });

    const [tags, links, tomb] = await t.run(async (ctx) => [
      await ctx.db.query("tags").collect(),
      await ctx.db.query("event_links").collect(),
      await ctx.db.get(tombId),
    ] as const);
    expect(tags).toEqual([]);
    expect(links).toEqual([]);
    // A record merged into the deleted person stays hidden instead of coming back as a contact.
    expect(tomb?.merged_into).toBe(personId);
  });
});
