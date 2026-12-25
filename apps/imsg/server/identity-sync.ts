import type { BBContact } from "./bb-types";
import type { BlueBubbles } from "./bluebubbles";
import type { Config } from "./config";

const REFRESH_MS = 10 * 60 * 1000; // piggybacks ContactBook's own refresh cadence
// An unchanged address book is re-sent once a day, so the graph still converges if a row is edited or removed server-side.
const RESEND_UNCHANGED_MS = 24 * 60 * 60 * 1000;

type SyncResult = { ok: boolean; peopleCreated?: number; peopleReused?: number } | null;

/** Order-insensitive: a reshuffled export of the same cards is not a change. */
function contactsFingerprint(contacts: readonly ReturnType<typeof toContactCard>[]): string {
  return contacts.map((c) => JSON.stringify(c)).sort().join("\n");
}

/**
 * Pushes Apple Contacts to the identity graph in master-db, so imsg's person
 * view can resolve "who is this handle" beyond what BlueBubbles' contact
 * cache already gives the Mini. Each BlueBubbles contact card is
 * sent pre-grouped (all its phones/emails together) — see
 * convex/identity/ingestContacts.ts in the monorepo root for why that
 * grouping is load-bearing.
 *
 * No-ops (logs once, then stays silent) if CONVEX_SITE_URL or
 * APPLE_CONTACTS_INGEST_SECRET aren't configured — contact sync is optional,
 * imsg must keep working without it.
 */
export class IdentitySync {
  private timer: ReturnType<typeof setInterval> | null = null;
  private warned = false;
  private running: Promise<SyncResult> | null = null;
  private pushed: { fingerprint: string; at: number } | null = null;

  constructor(
    private client: BlueBubbles,
    private config: Pick<Config, "convexSiteUrl" | "appleContactsIngestSecret">,
    /** Fired after a successful push, so the Identity Mirror can shorten its
     * lag on Apple-side changes instead of waiting for its own 5-minute tick. */
    private onSynced?: () => void,
    private now: () => number = Date.now,
  ) {}

  start(): void {
    if (!this.config.convexSiteUrl || !this.config.appleContactsIngestSecret) {
      console.log("identity-sync: CONVEX_SITE_URL/APPLE_CONTACTS_INGEST_SECRET not set, skipping");
      return;
    }
    void this.syncOnce();
    this.timer = setInterval(() => void this.syncOnce(), REFRESH_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One push at a time: an older export finishing last would withdraw what a newer one just added. */
  syncOnce(): Promise<SyncResult> {
    return (this.running ??= this.push().finally(() => (this.running = null)));
  }

  private async push(): Promise<SyncResult> {
    const { convexSiteUrl, appleContactsIngestSecret } = this.config;
    if (!convexSiteUrl || !appleContactsIngestSecret) return null;

    try {
      // A connection error rejects rather than answering, and nothing awaits this: left uncaught it ends the server.
      const result = await this.client.contacts();
      if (!result.ok) {
        console.error(`identity-sync: failed to fetch contacts: ${result.error}`);
        return null;
      }

      const contacts = result.value.map(toContactCard).filter((c) => c.phones.length > 0 || c.emails.length > 0);
      if (contacts.length === 0) return { ok: true, peopleCreated: 0, peopleReused: 0 };
      // Every push re-reads each card's identities and person in Convex: about 7.7 MB of database I/O for ~1,500 cards.
      const fingerprint = contactsFingerprint(contacts);
      if (this.pushed?.fingerprint === fingerprint && this.now() - this.pushed.at < RESEND_UNCHANGED_MS) {
        return { ok: true, peopleCreated: 0, peopleReused: 0 };
      }

      const res = await fetch(`${convexSiteUrl}/identity/ingest-contacts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${appleContactsIngestSecret}`,
        },
        // contacts() is the whole address book, so a handle missing here has left it.
        body: JSON.stringify({ source: "apple_contact", contacts, complete: true }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) {
        console.error(`identity-sync: ingest failed with status ${res.status}`);
        return null;
      }
      const body = (await res.json()) as {
        peopleCreated: number; peopleReused: number; handlesWithdrawn?: number; withdrawalRefused?: boolean;
      };
      console.log(
        `identity-sync: synced ${contacts.length} contacts (${body.peopleCreated} new, ${body.peopleReused} reused, ${body.handlesWithdrawn ?? 0} handles withdrawn)`,
      );
      if (body.withdrawalRefused) {
        console.error("identity-sync: more than half the known handles are missing from Contacts, so none were withdrawn");
      }
      this.pushed = { fingerprint, at: this.now() };
      this.onSynced?.();
      return { ok: true, ...body };
    } catch (err) {
      if (!this.warned) {
        console.error(`identity-sync: ${err instanceof Error ? err.message : String(err)}`);
        this.warned = true;
      }
      return null;
    }
  }
}

/**
 * Deliberately drops `avatar` — it's raw base64 image bytes, not a URL, and
 * a single contact photo can alone exceed Convex's 1MiB per-document cap
 * (hit in practice against a real 1518-contact export). The bridge
 * mirrors photos into Convex storage through PhotoMirror, which
 * reads the same AddressBook export this app has always used — nothing
 * downstream reads a photo out of the identity graph, so there's nothing to
 * lose by not duplicating it there.
 */
export function toContactCard(c: BBContact): {
  display_name?: string;
  first_name?: string;
  last_name?: string;
  nickname?: string;
  source_contact_id?: string;
  phones: string[];
  emails: string[];
} {
  const assembled = [c.firstName, c.lastName].filter(Boolean).join(" ").trim();
  const displayName = c.displayName?.trim() || c.nickname?.trim() || assembled || undefined;
  return {
    display_name: displayName,
    // Structured parts, passed through losslessly alongside the assembled
    // display_name above — see convex/identity/ingestContacts.ts's
    // ContactCard. Unlike display_name (which prefers Apple's own
    // displayName/nickname string), these are always the raw first/last
    // fields, so the two can legitimately read differently.
    first_name: c.firstName?.trim() || undefined,
    last_name: c.lastName?.trim() || undefined,
    nickname: c.nickname?.trim() || undefined,
    source_contact_id: c.id || undefined,
    phones: (c.phoneNumbers ?? []).map((p) => p.address).filter(Boolean),
    emails: (c.emails ?? []).map((e) => e.address).filter(Boolean),
  };
}
