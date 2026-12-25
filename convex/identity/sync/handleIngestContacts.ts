import { internal } from "../../_generated/api";
import { httpAction } from "../../_generated/server";
import { cardHandle, markSharedHandles } from "../ingestContacts";

import { checkContactsIngestAuth, jsonResponse } from "./auth";

/**
 * Ingest endpoint for imsg's Apple Contacts sync job.
 *
 * Path:    POST /identity/ingest-contacts
 * Headers: Authorization: Bearer <APPLE_CONTACTS_INGEST_SECRET>
 * Body:    { "source": "apple_contact", "contacts": ContactCardIn[], "complete"?: true }
 *
 * Each ContactCardIn is one Apple Contacts card (imsg's BBContact), with all
 * of its phones/emails grouped together — see ingestContacts.ts for why that
 * grouping matters and how it's used. first_name/last_name/nickname/
 * source_contact_id are the structured parts (Phase 1 structured names);
 * optional so an older imsg build that hasn't shipped them yet still works.
 *
 * `complete` says these are all the cards there are, so a handle on none of them has left the address book (see
 * withdrawMissingHandles). Without it nothing is withdrawn.
 *
 * Response: { ok: true, peopleCreated, peopleReused, identitiesWritten, skippedNoHandles }, and for a complete
 * export { handlesWithdrawn, withdrawalRefused }.
 */
export const handleIngestContacts = httpAction(async (ctx, req) => {
  const authErr = checkContactsIngestAuth(req);
  if (authErr) return authErr;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return jsonResponse({ ok: false, error: "invalid JSON body" }, 400);
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return jsonResponse({ ok: false, error: "expected { source, contacts }" }, 400);
  }
  const body = raw as Partial<IngestBody>;
  if (typeof body.source !== "string" || !body.source.trim() || !Array.isArray(body.contacts)) {
    return jsonResponse({ ok: false, error: "expected { source, contacts }" }, 400);
  }
  for (const card of body.contacts) {
    if (
      !card ||
      typeof card !== "object" ||
      Array.isArray(card) ||
      !Array.isArray(card.phones) ||
      !Array.isArray(card.emails) ||
      !card.phones.every((p) => typeof p === "string") ||
      !card.emails.every((e) => typeof e === "string")
    ) {
      return jsonResponse({ ok: false, error: "invalid contact card" }, 400);
    }
  }
  const source = body.source;
  const contacts = source === "apple_contact" ? markSharedHandles(body.contacts) : body.contacts;

  const complete = source === "apple_contact" && body.complete === true;
  const values = complete ? [...new Set(contacts.flatMap((card) => [...card.phones, ...card.emails]))] : [];
  const withdrawalRefused = complete && (await ctx.runQuery(internal.identity.ingestContacts.exportLooksPartial, { values }));

  // Convex caps total mutation args at 1 MiB — a full Apple Contacts export
  // (1000+ cards) blows past that in one call. Sub-batch, same as Beeper's
  // handleIngest.ts does for messages.
  const totals = { peopleCreated: 0, peopleReused: 0, identitiesWritten: 0, skippedNoHandles: 0 };
  for (let i = 0; i < contacts.length; i += 50) {
    const slice = contacts.slice(i, i + 50);
    let result;
    try {
      result = await ctx.runMutation(internal.identity.ingestContacts.ingestContactsBatch, {
        source,
        contacts: slice,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("ArgumentValidationError") || message.includes("Validator error")) {
        return jsonResponse({ ok: false, error: "invalid contact card fields" }, 400);
      }
      throw error;
    }
    totals.peopleCreated += result.peopleCreated;
    totals.peopleReused += result.peopleReused;
    totals.identitiesWritten += result.identitiesWritten;
    totals.skippedNoHandles += result.skippedNoHandles;
  }

  if (!complete) return jsonResponse({ ok: true, ...totals });

  const cardHandles = contacts.flatMap((card) => (card.source_contact_id
    ? [...card.phones, ...card.emails].map((value) => cardHandle(card.source_contact_id!, value)) : []));
  let handlesWithdrawn = 0;
  let remaining = withdrawalRefused ? 0 : 1;
  while (remaining > 0) {
    const step = await ctx.runMutation(internal.identity.ingestContacts.withdrawMissingHandles, { values, cardHandles });
    handlesWithdrawn += step.withdrawn;
    remaining = step.remaining;
  }
  return jsonResponse({ ok: true, ...totals, handlesWithdrawn, withdrawalRefused });
});

type ContactCardIn = {
  display_name?: string;
  first_name?: string;
  last_name?: string;
  nickname?: string;
  source_contact_id?: string;
  phones: string[];
  emails: string[];
};

type IngestBody = {
  source: string;
  contacts: ContactCardIn[];
  complete?: boolean;
};
