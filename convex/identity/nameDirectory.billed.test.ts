import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { ALLOWED_EMAIL } from "../_lib/authed";
import { countReads, report } from "../readCounter.vitest";
import { readTest, SCALE, seedIdentityGraph } from "../readFixture.vitest";

// Production: 1,747 documents every call, about 390 bytes each; 289 calls/day, 100.5 MB/day (usage API 2026-12-01..07,
// convex logs n=3 on 2026-12-08). Every call collects people, tags and event_links whole.
const CEILING = 1_747;

// convex-test stamps _creationTime from Date.now(), so a frozen clock keeps the byte counts identical across runs.
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 7, 12) }));
afterEach(() => vi.useRealTimers());

test("nameDirectory billed reads over the production-size identity graph", async () => {
  const t = readTest().withIdentity({ email: ALLOWED_EMAIL });
  await t.run((ctx) => seedIdentityGraph(ctx));
  const run = await countReads(() => t.query(api.identity.queries.nameDirectory, {}));
  report("identity/queries:nameDirectory", { rows: SCALE.people, errors: run.errors, work: run.result.length, queries: run.queries,
    examined: run.examined, gets: run.gets, bytesPerDoc: Math.round(run.examinedBytes / run.examined), docs: run.docs });
  expect(run.queries).toBe(3);
  expect(run.examined).toBe(SCALE.people + SCALE.personTags + SCALE.eventLinks);
  expect(run.result.some((row: { crm: { tags: string[]; events: unknown[] } }) => row.crm.tags.length > 0 && row.crm.events.length > 0)).toBe(true);
  expect(run.errors).toBe(0);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 120_000);
