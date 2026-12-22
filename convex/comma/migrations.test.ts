import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../_generated/api";
import schema from "../schema";

import { commaModules } from "./testModules.vitest";

describe("conversation kinds", () => {
  test("ingest derives an iMessage conversation's kind and keeps isGroup in step", async () => {
    const t = convexTest(schema, commaModules);
    const ids = await t.mutation(internal.comma.internal.upsertConversations, { conversations: [
      { conversationKey: "dm:+15550001111", chats: [{ chatGuid: "iMessage;-;+15550001111", lastMessageAt: 1 }], displayName: "Alex",
        isGroup: false, participants: [{ address: "+15550001111", name: null }], isSpam: false, hasGroupPhoto: false, lastMessageAt: 1 },
      { conversationKey: "g:chat1", chats: [{ chatGuid: "iMessage;+;chat1", lastMessageAt: 1 }], displayName: "Crew",
        isGroup: true, participants: [], isSpam: false, hasGroupPhoto: false, lastMessageAt: 1 },
    ] });
    const dm = await t.run((ctx) => ctx.db.get(ids["iMessage;-;+15550001111"]!));
    const group = await t.run((ctx) => ctx.db.get(ids["iMessage;+;chat1"]!));
    expect(dm).toMatchObject({ kind: "dm", isGroup: false });
    expect(group).toMatchObject({ kind: "group", isGroup: true });
  });
});

describe("retired backfills", () => {
  const migrations = internal.comma.migrations;
  const page = { cursor: null, dryRun: true };

  test.each([
    ["backfillAccountsPage", () => migrations.backfillAccountsPage, { table: "comma_messages" as const, ...page }],
    ["backfillKindsPage", () => migrations.backfillKindsPage, page],
    ["backfillUnlistedPage", () => migrations.backfillUnlistedPage, page],
    ["backfillSlackThreadsPage", () => migrations.backfillSlackThreadsPage, page],
    ["backfillReactionKeysPage", () => migrations.backfillReactionKeysPage, page],
  ] as const)("%s rejects with retiredByReap39", async (name, ref, args) => {
    const t = convexTest(schema, commaModules);
    await expect(t.mutation(ref(), args as never)).rejects.toThrow(`retiredByReap39: comma/migrations:${name}`);
  });

  test.each([
    ["runAccountsBackfill", () => migrations.runAccountsBackfill],
    ["runKindsBackfill", () => migrations.runKindsBackfill],
    ["runUnlistedBackfill", () => migrations.runUnlistedBackfill],
    ["runSlackThreadsBackfill", () => migrations.runSlackThreadsBackfill],
    ["runReactionKeysBackfill", () => migrations.runReactionKeysBackfill],
  ] as const)("%s rejects with retiredByReap39", async (name, ref) => {
    const t = convexTest(schema, commaModules);
    await expect(t.action(ref(), { dryRun: true })).rejects.toThrow(`retiredByReap39: comma/migrations:${name}`);
  });
});
