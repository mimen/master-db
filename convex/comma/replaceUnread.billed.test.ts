import { expect, test } from "vitest";

import { internal } from "../_generated/api";
import { countReads, report } from "../readCounter.vitest";
import { readTest, SCALE, seedInbox } from "../readFixture.vitest";

// Production: 662 documents per call, every call (convex logs, 2026-12-08). The bridge posts every unread chat after
// each arrival and read-status change, so the steady-state call is an unchanged snapshot.
const CEILING = 662;

test("replaceUnread billed reads on an unchanged production-size snapshot", async () => {
  const t = readTest();
  const { accountId, unread } = await t.run((ctx) => seedInbox(ctx));
  const run = await countReads(() => t.mutation(internal.comma.internal.replaceUnread, { platform: "imessage", accountId, chats: unread }));
  report("comma/internal:replaceUnread", { rows: SCALE.imessageConversations, chats: unread.length, errors: run.errors, work: run.result.changed + run.result.unresolved,
    examined: run.examined, gets: run.gets, patches: run.patches, docs: run.docs });
  expect(run.result).toEqual({ changed: 0, unresolved: 0 });
  expect(unread).toHaveLength(SCALE.unreadChats);
  expect(run.errors).toBe(0);
  expect(run.docs).toBeLessThanOrEqual(CEILING);
}, 120_000);
