# Hill: Convex documents read in master-db

- **Outcome.** Master DB's database read I/O on the shared Comma deployment (`<comma-deployment>`), which bills against the team's 50 GB plan. Baseline is 2,031 MB/day (dashboard usage API, function breakdown, UTC days 2026-12-01 to 2026-12-07, `dev` class). Re-measure at checkpoints with the same read-only usage query over the seven complete UTC days after a change deploys, never by invoking a production function.
- **Metric.** Documents read per call at one site, lower is better, counted the way Convex bills them: every index row a query walks up to its limit, filtered out or not, plus one per `db.get` and one per patch or replace.
- **Shape.** Sweep then Climb. Each site below is an independent target with its own test file. A site's change lands as its own PR. The outcome is re-measured at checkpoints.
- **Harness.** `bunx vitest run billed` runs every site, about 3 s. Each site prints one line, `site=<name> rows=<fixture rows> errors=<n> work=<n> ... docs=<n>`, with the metric last. `errors` counts errors the call logged, and each test asserts it is 0. A call that throws fails its test and prints no line, which is a void run. `work` is a count the call returns, such as messages skipped or rows listed. One site: `bunx vitest run <site file>`. Version 1, the commit that adds this file. The counter is `convex/readCounter.vitest.ts`, ported from hub's `convex/readCounter.helper.ts` (which matched a production log at 2,130 documents) and adapted to convex-test 0.0.38. The fixtures are `convex/readFixture.vitest.ts`. The tests run in the ordinary `bun run test`.
- **Case.** One steady-state production call per site, on a synthetic fixture seeded inside convex-test at the scale that reproduces production's documents per call. Scale comes from read-only sources only: the usage API's per-table document counts (`identities` 8,433, `comma_messages` 60,288) and `bunx convex logs --jsonl` documents read per call on 2026-12-08. Every range, collect, take and paginate on a measured path sees production-sized data. Point lookups by unique key do not grow with table size and get realistic per-key multiplicity instead. No production row is copied.
- **Baseline.** Per site, at the commit that adds this file. The counts are deterministic.

  | Site | Prod MB/day | Prod calls/day | Prod docs/call (logs) | Fixture rows | Baseline docs |
  |---|---:|---:|---|---:|---:|
  | `comma/queries:listConversations` | 683.8 | 5,632 | median 172, 152 to 1,166, n=75 | 1,200 conversations | 995 (first page 215 + next page 780) |
  | `comma/gmailSync:ingestThread` | 319.9 | 47,073 | median 6, 6 to 12, n=624 | 21 threads | 6 |
  | `comma/internal:replaceUnread` | 315.2 | 863 | 662 every call, n=10 | 1,200 conversations, 341 chats | 662 |
  | `todoist/.../extractProjectMetadata` | 116.6 | 42 | no sample; 2.78 MB/call | 4,700 items | 5,950 |
  | `identity/queries:nameDirectory` | 100.5 | 289 | 1,747 every call, n=3 | 1,700 people | 1,747 |
  | `identity/canonicalReconciliation:reconcileBatch` | 58.5 | 2,286 | median 44, 7 to 143, mean 47.7, n=381 | 50 cards | 49 |
  | `identity/internal:assignCluster` | 57.1 | 3,656 | no sample; 15.6 KB/call | 5-identity cluster on a 22-identity person (harness v2, H23) | 29 |
  | `comma/internal:upsertMessages` | 53.6 | 954 | 41 to 42, n=10 | 41 messages | 42 |

  These eight are 1,705 MB/day, 84% of the outcome.

  **Noise floor.** Zero. Two full runs printed identical `site=` lines on every site. A count needs no repeats; `ab.py -n 3` confirms an exact delta.

  **Headroom.** Each site's floor is the documents its result needs. For example, `replaceUnread` on an unchanged snapshot needs about one, against 662 today.

  **Smallest win kept.** 1 document per call on a site whose test proves the mechanism.
- **Guardrails.** Each site test's result assertions: same return value, same work count, and no new writes or patches. The existing behavior suites for the function stay green. `examinedBytes` and `getBytes` must not rise on a site whose docs fall. A cut that moves reads to another function must show both functions' counts.
- **Regression gate.** `bun run typecheck && bun run lint && bun run test`, green at baseline.
- **Forbidden shortcuts.**
  - Never rename a stored or public field.
  - Never loosen a validator.
  - Never leave a reader that accepts two forms.
  - Never shrink the fixture, the batch, or the page size in a test to move its number. A harness change gets a `harness` row and a new baseline.
  - Never change the counter to bill less.
  - Never cache across calls past what Convex's reactivity guarantees. A query must still re-run on the writes that change its result.
  - Never drop a check the function performs, such as the protected-legacy drift check or `assertAllowed`.
  - Never run a measurement against production, and never write production data. Production numbers come only from the usage API and `convex logs`.
  - Never add a `package.json` script or an env flag for the harness.
  - Never special-case fixture values in runtime code.
- **Stop.** All eight sites attempted at least twice each, and the outcome down 50% (to 1,015 MB/day or less) at comparable workload over seven complete UTC days. Or stop earlier when every remaining hypothesis in the ledger is marginal (under 5% of its site).

## Fixture assumptions

- **`people` 1,700, tags 40, event links 7.** Inferred from `nameDirectory` reading 1,747 documents per call, which is a full scan of exactly those three tables. `sourceState` reading 4,412 (all people plus `airtable_human` identities plus 7 protected gets) agrees with the graph's 2,700 or so `airtable_human` rows.
- **`replaceUnread` 320 unread conversations and 341 posted chats.** Production reads 662 per call: the account, one alias per posted chat, and every row in the unread index. The total matches by construction. The split between aliases and unread rows is inferred, not measured.
- **`listConversations` 1,200 iMessage conversations.** Not measurable read-only. The count only sets how many pages exist; a page's cost depends on its rows' joins. The first page reads 215 against production's median 172.
- **`extractProjectMetadata` 4,700 items and 100 projects.** Sized so bytes per call (2.77 MB) match production's 2.78 MB. The project count is a guess and shifts the inferred item count.
- **`assignCluster` gap.** The fixture's typical cluster reads 10 documents. Production's 15.6 KB per call implies about 29 at 537 B per document. Production people likely carry Beeper participant identities (WhatsApp, Signal) that the graph does not create. Harness v2 (H23) adds those identities and reads 29; v1 numbers for this site do not compare.
- **`reconcileBatch` card mix.** 3 matched unchanged cards, 10 unmatched, 37 without handles, chosen so the batch lands near production's mean of 47.7. The 7 protected legacy ids are replaced by seeded stand-ins for the test only.

## Next hypotheses

Each names the read pattern that looks wasteful. None is tested.

**`comma/queries:listConversations`** (`convex/comma/queries.ts`)
1. `personForNormalized` collects every identity row for a handle, about 3 per phone (apple_contact, imessage, airtable_human), to find the first with a person. `photos.ts:21`.
2. A group row with an inbound last message runs `findMessage` only to get the sender's address. Storing it on `lastMessage` removes the read. `queries.ts:156`.
3. Every row reads its `comma_conversation_state` (`queries.ts:128`), and a followed Slack thread reads it twice, once in `listed()` (`queries.ts:181`) and again in `withConversationState`.
4. The outcome lever is call count. 5,632 calls a day are reactive re-runs of pages whose rows a sync rewrote. Fewer no-op conversation writes upstream (`upsertConversations` already skips unchanged rows) cut re-runs.

**`comma/gmailSync:ingestThread`** (`convex/comma/gmailSync.ts`)
1. `retractAbsent` collects the whole thread on every call even when every posted message was just found (`:170`). It is the only read that grows with thread length.
2. The conversation is re-read at `:122` right after `existing` was loaded (`:86`) and patched (`:115`).
3. Each held message costs a `findMessage` (`:135`) that the `retractAbsent` range read already returns.
4. A miss on the account index falls through to the legacy `.collect()` (`conversationLookup.ts:26`, `:53`), a second empty probe on every new message.

**`comma/internal:replaceUnread`** (`convex/comma/internal.ts:297`)
1. The bridge posts the full unread snapshot after every arrival and read-status change and every 2 minutes (`apps/imsg/server/bridge/unread.ts`). An unchanged snapshot still reads 662 documents. Storing a snapshot hash and returning early would cost about 2.
2. Every posted chat GUID re-resolves its alias (`findAlias`, 341 reads). The unread rows already carry `chatGuids`, so the map can be built from the 320 rows read anyway.

**`todoist/computed/mutations/extractProjectMetadata`**
1. A full `todoist_items` scan with `.filter(is_deleted)` to find about 25 metadata tasks (`extractProjectMetadata.ts:15`). An index on the metadata marker, or the `active_by_project` index when `projectId` is given, would read only those.
2. `todoist_projects` is matched with `.filter(todoist_id).first()` (`:52`), walking projects in creation order. That is 1,225 of the 5,950 documents; the `by_todoist_id` index makes it one per project.
3. The webhook triggers a full pass for every single-item event (`webhook.ts:258`).

**`identity/queries:nameDirectory`** (`convex/identity/queries.ts:285`)
1. Every call reads the whole directory, 289 times a day, for data that rarely changes. A stored snapshot or a change cursor removes the scan.
2. `personCrmMaps` scans every `tags` row, chat tags included (`queries.ts:64`). An index range on `person_id` skips them.

**`identity/canonicalReconciliation:reconcileBatch`**
1. `ingestOneCard` runs without a `reconciled` set (`canonicalReconciliation.ts:65`), so `recomputePersonAggregates` reads the person and all their identities for every matched card even when nothing changed. That is 17 of the batch's 42 card documents.
2. The same person is read three times per card (`ingestContacts.ts:103`, `:235`, `internal.ts:282`).
3. The `by_value` read per handle (`ingestContacts.ts:110`) returns every source's rows, about 3 per phone, when `prior` already holds the same-source rows.
4. The 7 protected gets run on all 381 batches, about 2,667 documents per sync run (`canonicalReconciliation.ts:42`); `sourceState` already checks once per run.

**`identity/internal:assignCluster`** (`convex/identity/internal.ts:364`)
1. A person with k keys has all their identities recomputed k times per run, once per cluster (`resolve.ts:171`, `internal.ts:407`).
2. The person is read twice per call (`internal.ts:379`, `:282`).
3. `listIdentitiesPage` drops `person_id` (`internal.ts:181`), so the action cannot skip clusters that already point at one person, and every run makes 3,656 mutations.

**`comma/internal:upsertMessages`** (`convex/comma/internal.ts:143`)
1. Reconcile re-posts every message of the last 24 hours every 2 minutes (`apps/imsg/server/bridge/reconcile.ts:76`), each with the version Convex already holds. A bridge that skips rows it already posted removes most calls.
2. One `findMessage` per row (`internal.ts:160`). The batch's rows could come from one range read per conversation.
3. A re-posted tapback misses `findMessage` twice (`conversationLookup.ts:50`) and then collects the target's reactions only to write nothing.
