import { v } from "convex/values";

import { normalizeEmail, normalizePhone } from "../../apps/imsg/shared/address";
import type { Doc, Id } from "../_generated/dataModel";
import { internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import { internalMutation } from "../comma/changeLog";

import { recomputeAggregatesOf, recomputePersonAggregates } from "./internal";

/**
 * Ingest for any source that natively groups multiple handles into one
 * record (an Apple Contacts card, an Airtable Human row with several phone
 * fields). Unlike upsertIdentitiesBatch/assignCluster in internal.ts — which
 * treat every handle as an independent candidate and rely on the
 * normalized-key resolver to notice two handles belong together — this
 * trusts the source record's own grouping: every phone/email on one card is
 * attached to the SAME person at ingest time, no clustering pass needed.
 *
 * This is what lets a person with a mobile number AND a home number (which
 * don't share a normalized key with each other) still end up as one person
 * instead of two. resolveIdentities keeps running for CROSS-source linking
 * only — e.g. matching one of these phones against a Beeper WhatsApp identity
 * that happens to normalize the same.
 *
 * Idempotent: re-ingesting the same card updates its identities in place
 * (dedupe key is (value, source)) rather than duplicating rows.
 * Airtable identities additionally key on their Human source_contact_id.
 * canonicalReconciliation removes withdrawn Airtable handles after complete reads;
 * withdrawMissingHandles below marks withdrawn Apple ones.
 */

// No img_url: raw contact-photo bytes can alone exceed Convex's 1MiB
// per-document cap (hit in practice — see identity-sync.ts's toContactCard
// docstring in the imsg repo for the full story). Photos stay out of the
// identity graph; imsg already serves them via its own avatar route.
// (Airtable attachment URLs have the same "don't store this" problem for a
// different reason — they're signed and expire, so a stored URL rots.)
const contactCard = v.object({
  display_name: v.optional(v.string()),
  // Structured name parts, as the source presents them — see
  // convex/schema/identity/identities.ts's docstring for how these relate to
  // display_name. Apple sends first_name/last_name/nickname/source_contact_id;
  // Airtable sends first_name/last_name only (no nickname/org column).
  first_name: v.optional(v.string()),
  last_name: v.optional(v.string()),
  nickname: v.optional(v.string()),
  // The source's own contact-record id (e.g. Apple's "UUID:ABPerson"),
  // retained for a future Apple write-back — see identities.source_contact_id.
  source_contact_id: v.optional(v.string()),
  phones: v.array(v.string()),
  emails: v.array(v.string()),
  // The source's own record id (e.g. an Airtable "rec..." id). When present,
  // patched onto the person as airtable_human_id for the person-view deep
  // link out. Source-specific by design — only Airtable has this today.
  airtable_record_id: v.optional(v.string()),
});

export type ContactCard = {
  display_name?: string;
  first_name?: string;
  last_name?: string;
  nickname?: string;
  source_contact_id?: string;
  phones: string[];
  emails: string[];
  airtable_record_id?: string;
};

export type IngestCardResult =
  | { outcome: "skipped_no_handles" }
  | { outcome: "skipped_no_match" }
  | { outcome: "created"; personId: Id<"people">; identitiesWritten: number }
  | { outcome: "reused"; personId: Id<"people">; identitiesWritten: number };

/**
 * Ingest one pre-grouped card. Shared by ingestContactsBatch (the background
 * sync loop) and addPersonFromAirtable (the explicit "Add Contact" action) —
 * same merge rules either way, only whether an unmatched card creates a new
 * person differs (link_only).
 */
export async function ingestOneCard(
  ctx: MutationCtx,
  source: string,
  card: ContactCard,
  link_only: boolean,
  reconciled?: Set<Id<"people">>,
  /** The Airtable card's own identity rows, when the caller has already read them. */
  airtableRows?: Doc<"identities">[],
): Promise<IngestCardResult> {
  const now = new Date().toISOString();
  const handles: Array<{ value: string; kind: "phone" | "email"; normalized: string }> = [];
  for (const phone of card.phones) {
    if (!phone) continue;
    handles.push({ value: phone, kind: "phone", normalized: normalizePhone(phone) });
  }
  for (const email of card.emails) {
    if (!email) continue;
    handles.push({ value: email, kind: "email", normalized: normalizeEmail(email) });
  }
  if (handles.length === 0) return { outcome: "skipped_no_handles" };

  // Reuse a person if any of this card's handles already exist under this
  // same source (re-ingest) — checked first so re-syncing a known card
  // doesn't spawn a duplicate person if its cross-source match logic below
  // would otherwise find nothing.
  // Whichever path finds the person keeps its doc, so the airtable link and the aggregates below need no re-read.
  let person: Doc<"people"> | null = null;
  if (source === "airtable_human" && card.airtable_record_id) {
    const linked = await ctx.db.query("people").withIndex("by_airtable_human", (q) => q.eq("airtable_human_id", card.airtable_record_id)).collect();
    person = linked.find((p) => !p.merged_into) ?? null;
  }
  const sameSourceCard = (row: Doc<"identities">): boolean => row.source === source &&
    (source !== "airtable_human" || row.source_contact_id === card.source_contact_id);
  const rowsByValue = new Map<string, Doc<"identities">[]>();
  if (source === "airtable_human" && card.source_contact_id) {
    // Only same-source rows are ever used, and an Airtable card's are one index range; a value's other sources are not.
    const own =
      airtableRows ??
      (await ctx.db
        .query("identities")
        .withIndex("by_source_contact", (q) => q.eq("source", source).eq("source_contact_id", card.source_contact_id))
        .collect());
    for (const h of handles) rowsByValue.set(h.value, own.filter((row) => row.value === h.value));
  }
  for (const h of handles) {
    const rows =
      rowsByValue.get(h.value) ??
      (await ctx.db
        .query("identities")
        .withIndex("by_value", (q) => q.eq("value", h.value))
        .collect());
    rowsByValue.set(h.value, rows);
    const sameSource = rows.find(sameSourceCard);
    if (!person && sameSource?.person_id) {
      const p = await ctx.db.get(sameSource.person_id);
      if (p && !p.merged_into) {
        person = p;
        break;
      }
    }
  }

  // Otherwise, cross-source link: if any handle's normalized value already
  // belongs to a person from another source (e.g. a Beeper WhatsApp
  // identity), join that person instead of creating a new one.
  if (!person) {
    for (const h of handles) {
      if (!h.normalized) continue;
      const match = await ctx.db
        .query("identities")
        .withIndex("by_normalized", (q) => q.eq("normalized", h.normalized))
        .first();
      if (match?.person_id) {
        const p = await ctx.db.get(match.person_id);
        if (p && !p.merged_into) {
          person = p;
          break;
        }
      }
    }
  }

  const wasReused = person !== null;
  if (!person && link_only) return { outcome: "skipped_no_match" };

  let personId = person?._id ?? null;
  if (!personId) {
    personId = await ctx.db.insert("people", {
      display_name: undefined,
      normalized_phones: [],
      normalized_emails: [],
      identity_count: 0,
      message_count: 0,
      is_self: false,
      auto_clustered: true,
      created_at: now,
      updated_at: now,
    });
  }

  const movedFrom = new Set<Id<"people">>();
  let identitiesWritten = 0;
  for (const h of handles) {
    const rows =
      rowsByValue.get(h.value) ??
      (await ctx.db
        .query("identities")
        .withIndex("by_value", (q) => q.eq("value", h.value))
        .collect());
    rowsByValue.delete(h.value);
    const existing = rows.find(sameSourceCard);
    if (existing) {
      // A handle on two cards (a typo'd or shared address) is written by each sync of
      // either card. A different card replaces the name as one unit, so a row never mixes
      // one card's display_name with another's first and last name. The same card (or one
      // without an id) fills field by field: a value it omits this time never clears one.
      const sameCard = !card.source_contact_id || !existing.source_contact_id || card.source_contact_id === existing.source_contact_id;
      const cardHasName = Boolean(card.display_name || card.first_name || card.last_name || card.nickname);
      const replace = !sameCard && cardHasName;
      const nextDisplayName = replace ? card.display_name : card.display_name || existing.display_name;
      const nextFirstName = replace ? card.first_name : card.first_name || existing.first_name;
      const nextLastName = replace ? card.last_name : card.last_name || existing.last_name;
      const nextNickname = replace ? card.nickname : card.nickname || existing.nickname;
      const nextSourceContactId = card.source_contact_id || existing.source_contact_id;
      // Only write when something actually differs. This is the ~1,510-card
      // sync loop that runs every 10 minutes — patching (and bumping
      // updated_at) on every re-ingest of an unchanged card would rewrite
      // every identity every cycle and invalidate every reactive query
      // subscribed to it for no reason.
      const changed =
        existing.person_id !== personId ||
        existing.display_name !== nextDisplayName ||
        existing.first_name !== nextFirstName ||
        existing.last_name !== nextLastName ||
        existing.nickname !== nextNickname ||
        existing.source_contact_id !== nextSourceContactId ||
        existing.withdrawn_at !== undefined;
      if (changed) {
        if (existing.person_id && existing.person_id !== personId) movedFrom.add(existing.person_id);
        if (existing.person_id) reconciled?.delete(existing.person_id);
        reconciled?.delete(personId);
        await ctx.db.patch(existing._id, {
          person_id: personId,
          display_name: nextDisplayName,
          first_name: nextFirstName,
          last_name: nextLastName,
          nickname: nextNickname,
          source_contact_id: nextSourceContactId,
          withdrawn_at: undefined,
          updated_at: now,
        });
      }
    } else {
      reconciled?.delete(personId);
      await ctx.db.insert("identities", {
        person_id: personId,
        kind: h.kind,
        value: h.value,
        normalized: h.normalized,
        network: undefined,
        display_name: card.display_name,
        first_name: card.first_name,
        last_name: card.last_name,
        nickname: card.nickname,
        source_contact_id: card.source_contact_id,
        message_count: 0,
        chat_count: 0,
        is_self: false,
        source,
        first_seen_at: now,
        last_seen_at: now,
        created_at: now,
        updated_at: now,
      });
    }
    identitiesWritten++;
  }

  if (card.airtable_record_id) {
    const p = person ?? (await ctx.db.get(personId));
    if (p && !p.airtable_human_id) {
      reconciled?.delete(personId);
      const link = { airtable_human_id: card.airtable_record_id, updated_at: now };
      await ctx.db.patch(personId, link);
      if (person) person = { ...person, ...link };
    }
  }

  for (const previous of movedFrom) {
    await recomputePersonAggregates(ctx, previous);
    reconciled?.add(previous);
  }
  if (!reconciled?.has(personId)) {
    if (person) await recomputeAggregatesOf(ctx, person);
    else await recomputePersonAggregates(ctx, personId);
    reconciled?.add(personId);
  }
  return wasReused
    ? { outcome: "reused", personId, identitiesWritten }
    : { outcome: "created", personId, identitiesWritten };
}

const WITHDRAWALS_PER_CALL = 200;

async function missingHandles(ctx: QueryCtx, values: string[]): Promise<{ known: number; missing: Doc<"identities">[] }> {
  const present = new Set(values);
  const live = (
    await ctx.db
      .query("identities")
      .withIndex("by_source_contact", (q) => q.eq("source", "apple_contact"))
      .collect()
  ).filter((row) => !row.withdrawn_at);
  return { known: live.length, missing: live.filter((row) => !present.has(row.value)) };
}

/**
 * Whether an export said to be complete lacks more than half the known handles, which is more likely a signed-out
 * account than an edit. Ask before ingesting it: its own new handles would count as known.
 */
export const exportLooksPartial = internalQuery({
  args: { values: v.array(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { values }) => {
    const { known, missing } = await missingHandles(ctx, values);
    return missing.length * 2 > known;
  },
});

/**
 * After every card of a complete Apple Contacts export has been ingested, marks the handles no card carries any more.
 * Call until `remaining` is 0. Nothing is deleted: an old number still names an old thread.
 */
export const withdrawMissingHandles = internalMutation({
  args: { values: v.array(v.string()) },
  returns: v.object({ withdrawn: v.number(), remaining: v.number() }),
  handler: async (ctx, { values }) => {
    const { missing } = await missingHandles(ctx, values);
    const now = new Date().toISOString();
    const batch = missing.slice(0, WITHDRAWALS_PER_CALL);
    const affected = new Set<Id<"people">>();
    for (const row of batch) {
      await ctx.db.patch(row._id, { withdrawn_at: now, updated_at: now });
      if (row.person_id) affected.add(row.person_id);
    }
    for (const personId of affected) await recomputePersonAggregates(ctx, personId);
    return { withdrawn: batch.length, remaining: missing.length - batch.length };
  },
});

export const ingestContactsBatch = internalMutation({
  args: {
    source: v.string(), // "apple_contact" today; same shape works for a future Airtable ingester
    contacts: v.array(contactCard),
    // When true, a card that matches no existing person (same-source reuse
    // or cross-source normalized match) is skipped entirely rather than
    // creating a new one. Used by the Airtable sync: Milad wants Airtable to
    // enrich people he already has, not seed the graph with everyone in a
    // growing community database he's never actually talked to.
    link_only: v.optional(v.boolean()),
  },
  handler: async (ctx, { source, contacts, link_only }) => {
    let peopleCreated = 0;
    let peopleReused = 0;
    let identitiesWritten = 0;
    let skippedNoHandles = 0;
    let skippedNoMatch = 0;

    const reconciled = new Set<Id<"people">>();
    for (const card of contacts) {
      const result = await ingestOneCard(ctx, source, card, link_only ?? false, reconciled);
      switch (result.outcome) {
        case "skipped_no_handles":
          skippedNoHandles++;
          break;
        case "skipped_no_match":
          skippedNoMatch++;
          break;
        case "created":
          peopleCreated++;
          identitiesWritten += result.identitiesWritten;
          break;
        case "reused":
          peopleReused++;
          identitiesWritten += result.identitiesWritten;
          break;
      }
    }

    return { peopleCreated, peopleReused, identitiesWritten, skippedNoHandles, skippedNoMatch };
  },
});
