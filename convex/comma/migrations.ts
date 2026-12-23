import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";

import type { Doc } from "../_generated/dataModel";
import { internalAction, type MutationCtx } from "../_generated/server";
import { retiredByReap39 } from "../_lib/retired";

import { internalMutation } from "./changeLog";
import { slack } from "./conversationIdentity";
import { findByKey, findMessage } from "./conversationLookup";
import { scopeOf } from "./messageShape";
import { refreshLastMessage } from "./pendingSends";
import { inChannel } from "./slackSync";
import { mentionAnchorOf, refreshMentionAnchor, stateOf, writeState } from "./triage";

const pageResult = v.object({ scanned: v.number(), changed: v.number(), cursor: v.string(), isDone: v.boolean() });

// REAP-39 stage 1: the accounts, kinds, unlisted, Slack threads, and reaction keys backfills have run everywhere.
const ACCOUNTS_TABLES = ["comma_conversations", "comma_chat_aliases", "comma_messages", "comma_attachments", "comma_scheduled"] as const;
const pageArgs = { cursor: v.union(v.string(), v.null()), limit: v.optional(v.number()), dryRun: v.boolean() };
const runArgs = { dryRun: v.boolean(), limit: v.optional(v.number()) };

export const backfillAccountsPage = internalMutation({
  args: { table: v.union(...ACCOUNTS_TABLES.map((name) => v.literal(name))), ...pageArgs },
  handler: () => retiredByReap39("comma/migrations:backfillAccountsPage"),
});

export const runAccountsBackfill = internalAction({
  args: runArgs,
  handler: () => retiredByReap39("comma/migrations:runAccountsBackfill"),
});

export const backfillKindsPage = internalMutation({
  args: pageArgs,
  handler: () => retiredByReap39("comma/migrations:backfillKindsPage"),
});

export const runKindsBackfill = internalAction({
  args: runArgs,
  handler: () => retiredByReap39("comma/migrations:runKindsBackfill"),
});

export const backfillUnlistedPage = internalMutation({
  args: pageArgs,
  handler: () => retiredByReap39("comma/migrations:backfillUnlistedPage"),
});

export const runUnlistedBackfill = internalAction({
  args: runArgs,
  handler: () => retiredByReap39("comma/migrations:runUnlistedBackfill"),
});

export const backfillSlackThreadsPage = internalMutation({
  args: pageArgs,
  handler: () => retiredByReap39("comma/migrations:backfillSlackThreadsPage"),
});

export const runSlackThreadsBackfill = internalAction({
  args: runArgs,
  handler: () => retiredByReap39("comma/migrations:runSlackThreadsBackfill"),
});

export const backfillReactionKeysPage = internalMutation({
  args: pageArgs,
  handler: () => retiredByReap39("comma/migrations:backfillReactionKeysPage"),
});

export const runReactionKeysBackfill = internalAction({
  args: runArgs,
  handler: () => retiredByReap39("comma/migrations:runReactionKeysBackfill"),
});

/**
 * The mention anchors backfill, for threads from before the mention rule: stamps each Slack thread's `inChannel` the way
 * ingest does, and sets a channel thread's mention anchor from its stored messages. A settle from before the rule on a
 * message at or after the mention carries onto it. `anchored` counts the channel threads owed a reply under the rule. Idempotent and paged. Run the dry run first:
 *
 *   bunx convex run comma/migrations:runMentionAnchorsBackfill '{"dryRun":true}'
 *   bunx convex run comma/migrations:runMentionAnchorsBackfill '{"dryRun":false}'
 */
export const backfillMentionAnchorsPage = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), limit: v.optional(v.number()), dryRun: v.boolean() },
  returns: v.object({ ...pageResult.fields, anchored: v.number() }),
  handler: async (ctx, { cursor, limit, dryRun }) => {
    const page = await ctx.db.query("comma_conversations").paginate({ cursor, numItems: Math.min(limit ?? 25, 100) });
    let changed = 0;
    let anchored = 0;
    for (const row of page.page) {
      if (row.platform !== "slack" || !row.slack?.threadTs || !row.accountId) continue;
      const scope = { platform: "slack" as const, accountId: row.accountId };
      const parents = await Promise.all(slack.parentKeys(row.slack.channel).map((key) => findByKey(ctx, scope, key)));
      const stamped = { ...row, slack: { ...row.slack, inChannel: inChannel(parents.find((parent) => parent !== null)) } };
      const anchor = await mentionAnchorOf(ctx, stamped);
      if (anchor && (await stateOf(ctx, row._id))?.dismissedUnrespondedGuid !== anchor.guid && !await settledAfter(ctx, row, anchor)) anchored++;
      if (row.slack.inChannel === stamped.slack.inChannel && (await stateOf(ctx, row._id))?.mentionAnchor === anchor?.guid) continue;
      changed++;
      if (dryRun) continue;
      await ctx.db.patch(row._id, { slack: stamped.slack });
      await refreshMentionAnchor(ctx, stamped);
    }
    return { scanned: page.page.length, changed, anchored, cursor: page.continueCursor, isDone: page.isDone };
  },
});

/** A settle taken on a message at or after the mention, which the backfill carries onto the mention. */
async function settledAfter(ctx: MutationCtx, row: Doc<"comma_conversations">, anchor: Doc<"comma_messages">): Promise<boolean> {
  const guid = (await stateOf(ctx, row._id))?.dismissedUnrespondedGuid;
  const dismissed = guid ? await findMessage(ctx, scopeOf(row), guid) : null;
  return dismissed !== null && dismissed.dateCreated >= anchor.dateCreated;
}

const mentionAnchorsPageRef = makeFunctionReference<"mutation", { cursor: string | null; limit?: number; dryRun: boolean }, {
  scanned: number; changed: number; anchored: number; cursor: string; isDone: boolean;
}>("comma/migrations:backfillMentionAnchorsPage");

/** Runs every page and reports what changed, or with dryRun what would. */
export const runMentionAnchorsBackfill = internalAction({
  args: { dryRun: v.boolean(), limit: v.optional(v.number()) },
  returns: v.object({ scanned: v.number(), changed: v.number(), anchored: v.number() }),
  handler: async (ctx, { dryRun, limit }) => {
    const totals = { scanned: 0, changed: 0, anchored: 0 };
    let cursor: string | null = null;
    for (;;) {
      const page: { scanned: number; changed: number; anchored: number; cursor: string; isDone: boolean } =
        await ctx.runMutation(mentionAnchorsPageRef, { cursor, limit, dryRun });
      totals.scanned += page.scanned;
      totals.changed += page.changed;
      totals.anchored += page.anchored;
      if (page.isDone) return totals;
      cursor = page.cursor;
    }
  },
});

/**
 * The group-event previews backfill: moves a preview that stands on a group event (a member added or leaving) back to
 * the newest message the conversation can show, as ingest now does, so a group event no longer owes Milad a reply. A
 * settle taken on the group event carries onto the new preview. Idempotent and paged. Run the dry run first:
 *
 *   bunx convex run comma/migrations:runGroupEventPreviewsBackfill '{"dryRun":true}'
 *   bunx convex run comma/migrations:runGroupEventPreviewsBackfill '{"dryRun":false}'
 */
export const backfillGroupEventPreviewsPage = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), limit: v.optional(v.number()), dryRun: v.boolean() },
  returns: pageResult,
  handler: async (ctx, { cursor, limit, dryRun }) => {
    const page = await ctx.db.query("comma_conversations").paginate({ cursor, numItems: Math.min(limit ?? 25, 100) });
    let changed = 0;
    for (const row of page.page) {
      const preview = row.lastMessage && await findMessage(ctx, scopeOf(row), row.lastMessage.guid);
      if (!preview?.isGroupEvent) continue;
      changed++;
      if (dryRun) continue;
      await ctx.db.patch(row._id, { lastMessage: undefined });
      await refreshLastMessage(ctx, row._id);
      const state = await stateOf(ctx, row._id);
      const last = (await ctx.db.get(row._id))?.lastMessage;
      if (!last || (state?.dismissedUnrespondedGuid !== preview.guid && state?.dismissedWaitingGuid !== preview.guid)) continue;
      await writeState(ctx, row._id, last.isFromMe ? { dismissedWaitingGuid: last.guid } : { dismissedUnrespondedGuid: last.guid });
    }
    return { scanned: page.page.length, changed, cursor: page.continueCursor, isDone: page.isDone };
  },
});

const groupEventPreviewsPageRef = makeFunctionReference<"mutation", { cursor: string | null; limit?: number; dryRun: boolean }, {
  scanned: number; changed: number; cursor: string; isDone: boolean;
}>("comma/migrations:backfillGroupEventPreviewsPage");

/** Runs every page and reports what changed, or with dryRun what would. */
export const runGroupEventPreviewsBackfill = internalAction({
  args: { dryRun: v.boolean(), limit: v.optional(v.number()) },
  returns: v.object({ scanned: v.number(), changed: v.number() }),
  handler: async (ctx, { dryRun, limit }) => {
    const totals = { scanned: 0, changed: 0 };
    let cursor: string | null = null;
    for (;;) {
      const page: { scanned: number; changed: number; cursor: string; isDone: boolean } =
        await ctx.runMutation(groupEventPreviewsPageRef, { cursor, limit, dryRun });
      totals.scanned += page.scanned;
      totals.changed += page.changed;
      if (page.isDone) return totals;
      cursor = page.cursor;
    }
  },
});
