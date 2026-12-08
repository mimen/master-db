import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../../../_generated/api";
import { countReads, report } from "../../../readCounter.vitest";
import { readTest, seedTodoist, TODOIST } from "../../../readFixture.vitest";

// Production: 42 calls/day, 116.6 MB/day, so about 2.78 MB per call (usage API 2026-12-01..07; no log sample, no
// row count). triggerMetadataExtraction schedules it with no projectId after each sync; on an unchanged account every
// metadata row is already current, so the call reads and writes nothing else.
const CEILING = 5_950;

// convex-test stamps _creationTime from Date.now(), so a frozen clock keeps the byte counts identical across runs.
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 7, 12) }));
afterEach(() => vi.useRealTimers());

test("extractProjectMetadata billed reads for an unchanged full-account pass", async () => {
  const t = readTest();
  await t.run((ctx) => seedTodoist(ctx));
  const run = await countReads(() => t.mutation(internal.todoist.computed.mutations.extractProjectMetadata.extractProjectMetadata, {}));
  report("todoist/computed/mutations/extractProjectMetadata:extractProjectMetadata", { rows: TODOIST.items, errors: run.errors,
    work: run.result.processedProjects, queries: run.queries, examined: run.examined, gets: run.gets, patches: run.patches,
    examinedBytes: run.examinedBytes, docs: run.docs });
  expect(run.result).toEqual({ processedProjects: TODOIST.projects / TODOIST.metadataEvery, metadataTasksFound: TODOIST.projects / TODOIST.metadataEvery });
  expect(run.patches + run.writes).toBe(0);
  expect(run.errors).toBe(0);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 120_000);
