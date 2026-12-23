import { v } from "convex/values";

import { normalizeEmail, normalizePhone } from "../../apps/imsg/shared/address";
import type { Id } from "../_generated/dataModel";
import { internalQuery } from "../_generated/server";
import { internalMutation } from "../comma/changeLog";

import { cleanupPlan, fingerprint, semanticGuard, semanticStateProof, stateProof, stateProofSummary } from "./cleanupPlan";
import { ingestOneCard } from "./ingestContacts";
import { personAggregatePatch, recomputePersonAggregates } from "./internal";
import { assertProtectedPlan, protectedDriftCount, protectedLegacy } from "./protectedLegacy";

export const snapshotCard = v.object({
  humanId: v.string(),
  canonicalHumanId: v.union(v.string(), v.null()),
  display_name: v.optional(v.string()), first_name: v.optional(v.string()), last_name: v.optional(v.string()),
  phones: v.array(v.string()), emails: v.array(v.string()),
});

export const sourceState = internalQuery({
  args: {},
  returns: v.object({ humanIds: v.array(v.string()), legacyCount: v.number() }),
  handler: async (ctx) => {
    const rows = await ctx.db.query("identities").withIndex("by_source_contact", (q) => q.eq("source", "airtable_human")).collect();
    // Only linked people (an absent id sorts below every string), in creation order: the sync pages missing ids in this order.
    const people = (await ctx.db.query("people").withIndex("by_airtable_human", (q) => q.gte("airtable_human_id", "")).collect())
      .sort((a, b) => a._creationTime - b._creationTime);
    const legacy = rows.filter((r) => !r.source_contact_id);
    const protectedDrift = await protectedDriftCount((id) => ctx.db.get(id));
    return { humanIds: [...new Set([...rows.map((r) => r.source_contact_id), ...people.map((p) => p.airtable_human_id)].filter((id): id is string => Boolean(id)))],
      legacyCount: legacy.filter((r) => !protectedLegacy.has(r._id)).length + protectedDrift };
  },
});

export const reconcileBatch = internalMutation({
  args: { cards: v.array(snapshotCard), expectedStateFingerprint: v.optional(v.string()), expectedPostwriteFingerprint: v.optional(v.string()), semanticGuard: v.optional(semanticGuard) },
  returns: v.object({ peopleReused: v.number(), identitiesWritten: v.number(), identitiesRemoved: v.number(), skippedNoMatch: v.number(), linksUpdated: v.number() }),
  handler: async (ctx, { cards, expectedStateFingerprint, expectedPostwriteFingerprint, semanticGuard: guard }) => {
    if (cards.length > 50) throw new Error("Canonical reconciliation batch exceeds 50 Humans");
    if (guard !== undefined || expectedStateFingerprint !== undefined || expectedPostwriteFingerprint !== undefined) {
      if (!expectedStateFingerprint || !/^[0-9a-f]{64}$/.test(expectedStateFingerprint) ||
          !expectedPostwriteFingerprint || !/^[0-9a-f]{64}$/.test(expectedPostwriteFingerprint))
        throw new Error("Paired SHA-256 cleanup batch proofs required");
    }
    if (await protectedDriftCount((id) => ctx.db.get(id))) throw new Error("Protected legacy identity drift");
    let identifiersBefore: Set<string> | undefined;
    if (expectedStateFingerprint !== undefined) {
      const state = { people: await ctx.db.query("people").collect(), identities: await ctx.db.query("identities").collect() };
      const actual = guard ? (await semanticStateProof(state, guard, cards)).fingerprint : (await stateProof(state)).fingerprint;
      if (actual !== expectedStateFingerprint) throw new Error("Cleanup batch pre-write state drift");
      if (guard?.scope === "touched")
        identifiersBefore = new Set(state.identities.map(row => `${row.kind}:${row.normalized}`));
    }
    const result = { peopleReused: 0, identitiesWritten: 0, identitiesRemoved: 0, skippedNoMatch: 0, linksUpdated: 0 };
    const affected = new Set<Id<"people">>();
    const validated = new Set<Id<"people">>();
    for (const card of cards) {
      const prior = await ctx.db.query("identities").withIndex("by_source_contact", (q) => q.eq("source", "airtable_human").eq("source_contact_id", card.humanId)).collect();
      // Only the endpoint's verified resolution (or a complete Airtable absence) moves a link.
      if (card.canonicalHumanId !== card.humanId) {
        const linked = await ctx.db.query("people").withIndex("by_airtable_human", (q) => q.eq("airtable_human_id", card.humanId)).collect();
        for (const person of linked) {
          await ctx.db.patch(person._id, { airtable_human_id: card.canonicalHumanId ?? undefined });
          result.linksUpdated++;
        }
      }
      if (card.canonicalHumanId) {
        // With no link move, prior is exactly the canonical card's own rows, read before any write.
        const ingested = await ingestOneCard(ctx, "airtable_human", { ...card,
          source_contact_id: card.canonicalHumanId, airtable_record_id: card.canonicalHumanId }, true, undefined,
          card.canonicalHumanId === card.humanId ? prior : undefined);
        if (ingested.outcome === "reused") {
          result.peopleReused++;
          result.identitiesWritten += ingested.identitiesWritten;
          validated.add(ingested.personId);
        } else if (ingested.outcome === "skipped_no_match") result.skippedNoMatch++;
      }
      const keys = new Set([...card.phones.map((value) => `phone:${normalizePhone(value)}`), ...card.emails.map((value) => `email:${normalizeEmail(value)}`)]);
      for (const row of prior) {
        if (card.canonicalHumanId === card.humanId && keys.has(`${row.kind}:${row.normalized}`)) continue;
        await ctx.db.delete(row._id);
        if (row.person_id) affected.add(row.person_id);
        result.identitiesRemoved++;
      }
    }
    for (const personId of affected) await recomputePersonAggregates(ctx, personId);
    if (expectedPostwriteFingerprint !== undefined) {
      const state = { people: await ctx.db.query("people").collect(), identities: await ctx.db.query("identities").collect() };
      if (identifiersBefore) {
        const identifiersAfter = new Set(state.identities.map(row => `${row.kind}:${row.normalized}`));
        if ([...identifiersBefore].some(key => !identifiersAfter.has(key)))
          throw new Error("Cleanup batch would newly lose an identifier");
      }
      for (const id of new Set([...affected, ...validated])) {
        const person = state.people.find(row => row._id === id);
        if (person && personAggregatePatch(person, state.identities.filter(row => row.person_id === id)))
          throw new Error("Cleanup touched person aggregates are stale");
      }
      const actual = guard ? (await semanticStateProof(state, guard, cards)).fingerprint : (await stateProof(state)).fingerprint;
      if (actual !== expectedPostwriteFingerprint) throw new Error("Cleanup batch post-write state drift");
    }
    return result;
  },
});

// Final deletion is one atomic transaction, bound to the approved local replay.
export const cleanupState = internalQuery({
  args: { semanticGuard: v.optional(semanticGuard) },
  handler: async (ctx, { semanticGuard: guard }) => {
    const state = { people: await ctx.db.query("people").collect(), identities: await ctx.db.query("identities").collect() };
    const proof = await stateProof(state);
    return { ...proof, semanticFingerprint: guard ? (await semanticStateProof(state, guard)).fingerprint : undefined };
  },
});
export const removeLegacy = internalMutation({
  args: { plan: cleanupPlan },
  handler: async (ctx, { plan }) => {
    assertProtectedPlan(plan);
    const state = { people: await ctx.db.query("people").collect(), identities: await ctx.db.query("identities").collect() };
    const touched = plan.semanticGuard?.scope === "touched";
    const before = touched ? await stateProofSummary(state) : await stateProof(state);
    const semanticBefore = plan.semanticGuard ? await semanticStateProof(state, plan.semanticGuard) : undefined;
    const legacyIds = "legacyIds" in before ? before.legacyIds : before.legacy.map(({ id }) => id);
    if ((plan.semanticGuard
          ? semanticBefore!.fingerprint !== plan.semanticGuard.beforeRemovalFingerprint ||
            semanticBefore!.legacyFingerprint !== plan.semanticGuard.legacyFingerprint ||
            legacyIds.length !== plan.legacy.length || legacyIds.some((id, index) => id !== plan.legacy[index].id)
          : before.fingerprint !== plan.beforeRemovalFingerprint ||
            await fingerprint("legacy" in before ? before.legacy : []) !== await fingerprint(plan.legacy)) ||
        (!touched && before.replacementFingerprint !== plan.replacementFingerprint))
      throw new Error("Cleanup plan drift or unverified replacements");
    const affected = new Set<Id<"people">>();
    const byId = new Map(state.identities.map(row => [row._id, row]));
    // No rescan-and-delete: only the immutable approved IDs can be retired.
    const protectedIds = new Set((plan.protectedLegacy ?? []).map(({ id }) => id));
    for (const entry of plan.legacy.filter(({ id }) => !protectedIds.has(id))) {
      const row = byId.get(entry.id);
      if (!row || row.source !== "airtable_human" || row.source_contact_id) throw new Error("Cleanup legacy scope changed");
      await ctx.db.delete(entry.id);
      if (row.person_id) affected.add(row.person_id);
    }
    const removed = new Set(plan.legacy.filter(({ id }) => !protectedIds.has(id)).map(r => r.id));
    const remaining = state.identities.filter(r => !removed.has(r._id));
    const identifierKey = (row: (typeof state.identities)[number]) => `${row.kind}:${row.normalized}`;
    const beforeIdentifiers = new Set(state.identities.map(identifierKey));
    const afterIdentifiers = new Set(remaining.map(identifierKey));
    if (touched && [...beforeIdentifiers].some(key => !afterIdentifiers.has(key)))
      throw new Error("Cleanup would newly lose an identifier");
    const remainingByPerson = new Map<Id<"people">, typeof remaining>();
    for (const row of remaining) {
      if (!row.person_id) continue;
      const owned = remainingByPerson.get(row.person_id) ?? [];
      owned.push(row);
      remainingByPerson.set(row.person_id, owned);
    }
    const people = [];
    for (const person of state.people) {
      const patch = affected.has(person._id) ? personAggregatePatch(person, remainingByPerson.get(person._id) ?? []) : null;
      if (patch) await ctx.db.patch(person._id, patch);
      people.push(patch ? { ...person, ...patch } : person);
    }
    for (const person of people.filter(row => affected.has(row._id))) {
      if (personAggregatePatch(person, remainingByPerson.get(person._id) ?? []))
        throw new Error("Cleanup retired person aggregates are stale");
    }
    const afterState = { people, identities: remaining };
    const after = touched ? await stateProofSummary(afterState) : await stateProof(afterState);
    const semanticAfter = plan.semanticGuard ? await semanticStateProof(afterState, plan.semanticGuard) : undefined;
    if (plan.semanticGuard
      ? semanticAfter!.fingerprint !== plan.semanticGuard.afterRemovalFingerprint
      : after.fingerprint !== plan.afterRemovalFingerprint) throw new Error("Cleanup after-state does not match reviewed plan");
    return { removed: removed.size, beforeFingerprint: before.fingerprint, afterFingerprint: after.fingerprint,
      replacementFingerprint: before.replacementFingerprint, legacy: plan.legacy.filter(({ id }) => removed.has(id)),
      semanticBeforeFingerprint: semanticBefore?.fingerprint, semanticAfterFingerprint: semanticAfter?.fingerprint };
  },
});
