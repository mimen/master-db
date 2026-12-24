import { v } from "convex/values";

import { retiredByReap39 } from "../_lib/retired";
import { internalMutation } from "../comma/changeLog";
import { normalizedAddress, personForNormalized } from "../comma/personLookup";

import { recomputePersonAggregates } from "./internal";

/**
 * Hard-delete a person and every identity pointing at them, resolved by one of
 * their handles (phone/email). Internal-only, no undo — for removing test rows
 * or a genuinely bogus person, not a user-facing feature. Returns what it
 * removed so a one-off `convex run` reports cleanly.
 */
export const deletePersonByHandle = internalMutation({
  args: { handle: v.string() },
  handler: async (ctx, { handle }) => {
    const normalized = normalizedAddress(handle);
    if (!normalized) return { deleted: false as const, reason: "no person for handle" };
    const person = await personForNormalized(ctx, normalized);
    if (!person) return { deleted: false as const, reason: "no person for handle" };

    const personId = person._id;
    const identities = await ctx.db
      .query("identities")
      .withIndex("by_person", (q) => q.eq("person_id", personId))
      .collect();
    for (const i of identities) await ctx.db.delete(i._id);
    for (const tag of await ctx.db.query("tags").withIndex("by_person", (q) => q.eq("person_id", personId)).collect()) {
      await ctx.db.delete(tag._id);
    }
    for (const link of await ctx.db.query("event_links").withIndex("by_person", (q) => q.eq("person_id", personId)).collect()) {
      await ctx.db.delete(link._id);
    }
    const now = new Date().toISOString();
    for (const prior of await ctx.db.query("people").withIndex("by_merged_into", (q) => q.eq("merged_into", personId)).collect()) {
      await ctx.db.patch(prior._id, { merged_into: undefined, updated_at: now });
    }
    await ctx.db.delete(personId);
    return { deleted: true as const, personId, identitiesDeleted: identities.length };
  },
});

/**
 * Detach one source's identity for a handle from one card, then re-derive that person.
 * For a handle a card no longer carries: the Apple sync never prunes removed handles, so
 * a typo fixed in Contacts otherwise keeps naming the wrong person. Idempotent.
 */
export const removeStaleCardHandle = internalMutation({
  args: { handle: v.string(), source: v.string(), sourceContactId: v.string(), clearPhoto: v.optional(v.boolean()) },
  handler: async (ctx, { handle, source, sourceContactId, clearPhoto }) => {
    const normalized = normalizedAddress(handle);
    if (!normalized) return { removed: 0, people: [] };
    const rows = await ctx.db.query("identities").withIndex("by_normalized", (q) => q.eq("normalized", normalized)).collect();
    const stale = rows.filter((i) => i.source === source && i.source_contact_id === sourceContactId);
    for (const i of stale) await ctx.db.delete(i._id);
    const people = [...new Set(stale.flatMap((i) => (i.person_id ? [i.person_id] : [])))];
    for (const personId of people) {
      await recomputePersonAggregates(ctx, personId);
      // A photo the bridge linked through this handle belongs to the other card's person.
      if (clearPhoto) await ctx.db.patch(personId, { photoStorageId: undefined, photoHash: undefined, updated_at: new Date().toISOString() });
    }
    return { removed: stale.length, people };
  },
});

export const rederiveLockedStructuredNames = internalMutation({
  args: {},
  handler: () => retiredByReap39("identity/admin:rederiveLockedStructuredNames"),
});

export const migratePriorityToNumeric = internalMutation({
  args: {},
  handler: () => retiredByReap39("identity/admin:migratePriorityToNumeric"),
});

export const migratePersonTags = internalMutation({
  args: {},
  handler: () => retiredByReap39("identity/admin:migratePersonTags"),
});
