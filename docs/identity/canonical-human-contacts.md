# Canonical Human contacts

Master DB reads Human names and display contacts from AUF's Convex on Comma's `comma-identity-read` lane (AUF `convex/commaIdentity.ts`). Every email and phone join key comes from AUF's canonical contact assignments, including secondary contacts and assignments beyond the old slot limits. The endpoint returns a resolution for every requested Human, even when its contacts are empty or it is tombstoned. Master DB follows that evidence for stored Human links and reconciles source-owned identities after a complete successful snapshot. Conflicted assignments remain available for matching, as in AUF's existing contact DTO reader.

`syncAirtableHumans` reads AUF `commaIdentity:humans` pages of 100 Humans and asks AUF for their contact assignments. It completes all reads before writing to the identity graph. Any failed contact read aborts the run. The snapshot also reads all previously linked or source-owned Human IDs, so missing Humans, redirects, and tombstones are reconciled. Identities use the existing `source_contact_id` field for per-Human ownership and the `by_source_contact` index. Withdrawal removes only that Human's `airtable_human` identities, then recomputes person aggregates from remaining identities. Apple, Beeper, manual, and other sources remain. The existing `airtable-humans-sync` cron in `convex/crons.ts` runs every hour and still passes `link_only: true`, so unmatched Humans never create people.

`searchAirtableHumans` authorizes the caller before outbound reads. It searches names through AUF `commaIdentity:searchHumans` (Comma's `comma-identity-read` lane) and fetches canonical contacts for the matching IDs. Scalar `phone` and `email` retain the Primary Phone and Primary Email formatting only when normalized membership in the canonical set is proven. Excluded primaries fall back to canonical values; empty canonical rows are omitted. The `phones` and `emails` arrays carry every canonical handle through the client add-contact hook and `addPersonFromAirtable`. Older clients may still pass the optional scalar fields. Explicit add may create a person; the hourly sync may not.

## Configuration

The single credential is `op://<vault>/<canonical-contacts-token-item>/password`. Read it in memory and never log it. Set `AUF_CANONICAL_CONTACT_READ_TOKEN` on Master DB and `CANONICAL_CONTACT_READ_TOKEN` on AUF from that same value. Master DB also needs `AUF_CANONICAL_CONTACT_READ_URL`, the production AUF `.convex.site` URL ending in `/canonical-contacts/read`.

The POST body is exactly `{ "humanIds": ["recAAAAAAAAAAAAAA"] }`, with 1 to 100 valid Airtable Human IDs. Unknown keys, empty lists, and larger batches fail. There is no enumeration route or new public Convex RPC. Responses carry contacts with Human ID, channel, value, and primary flag, plus `resolutions` entries with requested `humanId` and nullable `canonicalHumanId`. Master requires one unique resolution for every requested ID. Missing evidence aborts before writes. The token grants no writes.

## Deployment and proof

1. Parent integrates the AUF endpoint and configures its token, then ships through AUF.network CI on main. Never deploy AUF locally.
2. Verify the deployed endpoint rejects missing/wrong authorization and invalid batches. Compare bounded real contact reads in memory; archive only counts and verdicts under the migration's mode-600 `C/` reports.
3. Configure Master DB's token and URL. Confirm the existing `.env.local` deployment marker is `dev:<comma-deployment>` without printing other variables.
4. Land the coordinated Master DB commit, then publish its backend with `CONVEX_DEPLOYMENT=dev:<comma-deployment> bunx convex dev --once`. The recorded backend mechanism is `.github/workflows/deploy-imsg.yml`, which explicitly does not deploy Convex. Main changes under `apps/imsg` independently trigger the existing Comma deployment workflow.
5. Complete the separately reviewed legacy cleanup below before enabling a successful canonical hourly run.
6. Observe a real scheduled `identity/airtableSync:syncAirtableHumans` completion from the unchanged hourly cron. A manual invocation is not hourly proof. Record timestamp, success, and aggregate counts without contact values. Keep the retiring C slots until the coordinator accepts that proof.

Run `bun run test convex/identity`, `bun run typecheck:convex`, and scoped ESLint for these changes. The root `bun run test`, `bun run typecheck`, and `bun run lint` remain repository gates; record unrelated baseline failures explicitly rather than claiming they passed.

## Existing-data cleanup gate

Existing `airtable_human` identities without `source_contact_id` cannot prove per-Human ownership. The hourly action refuses to write while any remain. Do not deploy merely to obtain a preview. Use the [offline operator](../../scripts/canonical-preview/README.md) against read-only snapshots first. It prepares private per-Human replacement/withdrawal evidence and exact before/after state fingerprints without interrupting the existing hourly job.

The internal action `identity/airtableSync:reconcileLegacyAirtableHumans` defaults to a read-only preview containing cards and initial state proof. Its response is sensitive and must be captured mode 600, never printed. Applying requires `{ apply: true, plan }` with the exact immutable plan produced by the offline replay and approved by the coordinator. A bare `apply: true` fails before writes.

The action compares the complete canonical cards with the reviewed manifest and validates paired pre/post proofs inside each replacement batch. The touched-state proof covers all Airtable legacy and canonical identities, links on affected people, and each batch's exact-value and normalized match candidates. Unrelated rows and fields are counted in the operator receipt. The final atomic mutation verifies the exact 2,295 legacy IDs, protects seven full rows, retires only the reviewed 2,288 IDs, checks the canonical replacement multiset, and rejects any newly lost global `(kind, normalized)` identifier. It recomputes affected aggregates and checks the reviewed after-state before committing. A read-only post-apply snapshot verifies these outcomes again.

Replacement batches can finish before a later drift rejection. No unreviewed deletion follows; capture a new preview for any retry. Independent-source rows enter a batch proof only when the card's lookup can consult them, including their provenance, owner, and index order. A new collision or changed match winner aborts that batch atomically. Generated canonical identity IDs and wall-clock fields are excluded because they cannot be predicted offline; legacy identity IDs and all legacy fields except creation-time metadata are bound. Preserve the full original snapshots independently.

No live cleanup is authorized by this document. Coordinator review of the exact restricted plan and archive precedes cleanup; a clean real hourly completion still gates downstream deletion.
