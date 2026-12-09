import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import { countReads, report } from "../readCounter.vitest";
import { email, readTest } from "../readFixture.vitest";

// Production: 47,063 calls/day, 44.1 MB/day, 1 document per call at the median, min 0, max 1, about 944 bytes (convex
// logs n=491, 2026-12-08). readThread asks it before every ingestThread; the steady-state call is a thread Comma holds
// that is out of the inbox and not from Milad, answered by the conversation row alone.
const CEILING = 1;

const NOW = Date.UTC(2026, 11, 7, 12);
const SELF = "me@example.test";
const THREADS = 21;

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW }));
afterEach(() => vi.useRealTimers());

test("worthKeeping billed reads for an archived thread Comma holds", async () => {
  const t = readTest();
  const accountId = await t.run((ctx) => ctx.db.insert("comma_accounts", {
    platform: "gmail", externalId: SELF, label: SELF, selfHandles: [SELF], health: "ok", createdAt: 1,
  }));
  for (let i = 0; i < THREADS; i++) {
    const threadId = `thread-${i}`;
    await t.mutation(internal.comma.gmailSync.ingestThread, { accountId, threadId, quiet: false, historyId: "90", messages: [{
      id: `${threadId}-0`, threadId, internalDate: NOW - 86_400_000 + i, labelIds: ["INBOX"], from: { address: email(i), name: null },
      to: [{ address: SELF, name: null }], cc: [], subject: `Subject ${i}`, snippet: "synthetic", bulk: false, text: "Synthetic body", model: {},
    }] });
  }
  const ask = (threadId: string) => countReads(() => t.query(internal.comma.gmailSync.worthKeeping,
    { accountId, threadId, inInbox: false, fromMe: false, addresses: [email(900), SELF] }));
  const run = await ask("thread-3");
  const unknown = await ask("thread-unknown");
  report("comma/gmailSync:worthKeeping", { rows: THREADS, errors: run.errors + unknown.errors, work: Number(run.result),
    unknownDocs: unknown.docs, examined: run.examined, gets: run.gets, docs: run.docs });
  expect(run.result).toBe(true);
  expect(unknown.result).toBe(false);
  expect(run.errors + unknown.errors).toBe(0);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 30_000);
