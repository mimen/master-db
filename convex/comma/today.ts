import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";

import { conversationFlags } from "../../apps/imsg/shared/chat-state";
import { TODAY_TIME_ZONE, todayCandidateState, todayWindow } from "../../apps/imsg/shared/today";
import type { Doc, Id } from "../_generated/dataModel";
import { query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { assertAllowed } from "../_lib/authed";
import { todayCandidate, todayMode, todayQueue, todayRun, todayView, type TodayCandidate, type TodayMode, type TodayRun } from "../schema/comma/validators";

import { sameSecret } from "./bridgeAuth";
import { internalMutation, mutation } from "./changeLog";
import { ruledOf } from "./conversationIdentity";
import { expandFlags } from "./conversationView";
import { listReader, stateOf, withConversationState } from "./views";

/**
 * The Today queue: one row per LA day. `run` is the latest build attempt and `queue` the latest
 * successful one, so a Regenerate in flight or a failed one never takes the day's queue away.
 * Every run transition is fenced by `run.attempt`. See apps/imsg/docs/today-queue.md.
 */

const REQUEST_EXPIRY_MS = 10 * 60_000;
const BUILD_EXPIRY_MS = 8 * 60_000;
const EXPIRED = { requested: "The Mini didn't pick it up", building: "The build timed out" } as const;

const expireRunRef = makeFunctionReference<"mutation", { day: string; attempt: number; status: "requested" | "building" }, null>(
  "comma/today:expireRun",
);

async function rowFor(ctx: QueryCtx, day: string): Promise<Doc<"comma_today_queue"> | null> {
  return await ctx.db.query("comma_today_queue").withIndex("by_day", (q) => q.eq("day", day)).unique();
}

function assertDay(day: string, dayStart: number) {
  const window = todayWindow(dayStart);
  if (window.day !== day || window.start !== dayStart) throw new Error("day and dayStart disagree");
}

/** Starts a new attempt unless one is already queued or running. Creates the day's row on first use. */
async function request(ctx: MutationCtx, day: string, dayStart: number, source: TodayRun["source"], mode: TodayMode): Promise<TodayRun> {
  const row = await rowFor(ctx, day);
  if (row && (row.run.status === "requested" || row.run.status === "building")) return row.run;
  const run: TodayRun = { status: "requested", attempt: (row?.run.attempt ?? 0) + 1, source, mode, requestedAt: Date.now() };
  if (row) await ctx.db.patch(row._id, { run });
  else await ctx.db.insert("comma_today_queue", { day, dayStart, run });
  await ctx.scheduler.runAfter(REQUEST_EXPIRY_MS, expireRunRef, { day, attempt: run.attempt, status: "requested" });
  return run;
}

/** The day's row with the clear log since dayStart, or null before anything was requested. */
export const get = query({
  args: { day: v.string() },
  returns: v.union(todayView, v.null()),
  handler: async (ctx, { day }) => {
    await assertAllowed(ctx);
    const row = await rowFor(ctx, day);
    if (!row) return null;
    const nextDayStart = todayWindow(row.dayStart + 26 * 3_600_000).start;
    const events = await ctx.db.query("comma_triage_events")
      .withIndex("by_clearedAt", (q) => q.gte("clearedAt", row.dayStart).lt("clearedAt", nextDayStart))
      .collect();
    const latest = new Map<Id<"comma_conversations">, number>();
    for (const event of events) latest.set(event.conversationId, Math.max(latest.get(event.conversationId) ?? 0, event.clearedAt));
    return {
      day: row.day, dayStart: row.dayStart, run: row.run, queue: row.queue ?? null,
      cleared: [...latest].map(([conversationId, at]) => ({ conversationId, at })),
    };
  },
});

/**
 * Update or Regenerate. A no-op while a build is queued or running; otherwise the next attempt.
 * No mode means Regenerate, which is all a client from before Update could ask for.
 */
export const requestBuild = mutation({
  args: { day: v.string(), dayStart: v.number(), mode: v.optional(todayMode) },
  returns: todayRun,
  handler: async (ctx, { day, dayStart, mode = "fresh" }) => {
    await assertAllowed(ctx);
    assertDay(day, dayStart);
    return await request(ctx, day, dayStart, "user", mode);
  },
});

/** The Mini subscribes to this with ConvexClient, so it is gated by the bridge secret instead of Convex Auth. */
export const pendingBuild = query({
  args: { bridgeKey: v.string() },
  returns: v.union(v.object({ day: v.string(), attempt: v.number() }), v.null()),
  handler: async (ctx, { bridgeKey }) => {
    if (!sameSecret(bridgeKey)) throw new Error("Unauthorized");
    const row = await ctx.db.query("comma_today_queue").withIndex("by_day").order("desc").first();
    return row?.run.status === "requested" ? { day: row.day, attempt: row.run.attempt } : null;
  },
});

// Ingest routes. They are mutations because the ingest route runs mutations.

const laHour = new Intl.DateTimeFormat("en-US", { timeZone: TODAY_TIME_ZONE, hour: "2-digit", hourCycle: "h23" });

/** A build Milad ran before 7:00 AM LA wall clock is overnight work, so the morning build still runs, once. */
function builtOvernight(run: TodayRun, day: string): boolean {
  const endedAt = run.status === "done" ? run.finishedAt : run.status === "failed" ? run.failedAt : Infinity;
  if (run.source !== "user" || !Number.isFinite(endedAt)) return false;
  const ended = todayWindow(endedAt);
  return ended.day < day || (ended.day === day && Number(laHour.format(endedAt)) < 7);
}

/** The 7:00 AM trigger, an Update. Requests when the day has no build yet, or only an overnight one; every call returns the current run. */
export const todaySchedule = internalMutation({
  args: { day: v.string(), dayStart: v.number() },
  returns: todayRun,
  handler: async (ctx, { day, dayStart }) => {
    assertDay(day, dayStart);
    const row = await rowFor(ctx, day);
    return row && !builtOvernight(row.run, day) ? row.run : await request(ctx, day, dayStart, "schedule", "update");
  },
});

/** How far back an Update looks for the session to continue, in day rows. */
const BASIS_DAYS = 14;

/**
 * The session behind the newest queue on or before `day`: today's, else an earlier day's. A newest queue with no
 * session, such as an empty Regenerate, has nothing to continue, so an older session never outlives it.
 */
async function sessionBasis(ctx: QueryCtx, day: string): Promise<{ sessionId: string; snapshotAt: number } | null> {
  const rows = await ctx.db.query("comma_today_queue").withIndex("by_day", (q) => q.lte("day", day)).order("desc").take(BASIS_DAYS);
  const queue = rows.find((row) => row.queue)?.queue;
  return queue?.session ? { sessionId: queue.session.id, snapshotAt: queue.snapshotAt } : null;
}

/**
 * requested(attempt) → building. startedAt is the snapshot time; null means another claim owns the day. An Update
 * also gets the session to continue, or a null basis when there is none, and then builds fresh.
 * A retry carrying the same claimId gets its startedAt back, so a lost response cannot fence out its own worker.
 */
export const todayClaim = internalMutation({
  args: { day: v.string(), attempt: v.number(), claimId: v.string() },
  returns: v.union(v.object({
    startedAt: v.number(),
    mode: todayMode,
    basis: v.union(v.object({ sessionId: v.string(), snapshotAt: v.number() }), v.null()),
  }), v.null()),
  handler: async (ctx, { day, attempt, claimId }) => {
    const row = await rowFor(ctx, day);
    if (!row || row.run.attempt !== attempt) return null;
    const mode = row.run.mode ?? "fresh";
    const claimed = async (startedAt: number) => ({ startedAt, mode, basis: mode === "update" ? await sessionBasis(ctx, day) : null });
    if (row.run.status === "building") return row.run.claimId === claimId ? await claimed(row.run.startedAt) : null;
    if (row.run.status !== "requested") return null;
    const startedAt = Date.now();
    await ctx.db.patch(row._id, { run: { ...row.run, status: "building", startedAt, claimId } });
    await ctx.scheduler.runAfter(BUILD_EXPIRY_MS, expireRunRef, { day, attempt, status: "building" });
    return await claimed(startedAt);
  },
});

/**
 * One page of build candidates, newest first, projected the way listConversations is. A row that could not be a
 * candidate even with a known sender (a Slack channel's chatter, a thread Milad doesn't follow, mail sent to a list,
 * an old Waiting) is dropped on its flags alone, before the projection's people and CRM reads.
 */
export const todayCandidates = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), numItems: v.number() },
  returns: v.object({ page: v.array(todayCandidate), continueCursor: v.string(), isDone: v.boolean() }),
  handler: async (ctx, { cursor, numItems }) => {
    const now = Date.now();
    const result = await ctx.db.query("comma_conversations")
      .withIndex("by_lastMessageAt")
      .order("desc")
      .filter((q) => q.and(q.neq(q.field("lastMessage"), undefined), q.neq(q.field("slack.following"), false)))
      .paginate({ cursor, numItems });
    const read = listReader(ctx);
    const page: TodayCandidate[] = [];
    for (const conversation of result.page) {
      const conversationState = await stateOf(ctx, conversation._id);
      if (!mayBeCandidate(conversation, conversationState, now)) continue;
      const view = await withConversationState(ctx, conversation, read, conversationState);
      const platform = view.platform ?? "imessage";
      const state = todayCandidateState({
        platform,
        flags: expandFlags(view.flags),
        known: view.known ?? true,
        isSpam: view.isSpam ?? false,
        bulk: view.gmail?.bulk,
        lastMessageAt: conversation.lastMessageAt,
      }, now);
      if (!state) continue;
      page.push({
        conversationId: view._id, title: view.displayName, isGroup: view.isGroup ?? false, kind: view.kind ?? "dm", platform, state,
        lastMessageAt: conversation.lastMessageAt, unreadCount: view.unreadCount ?? 0, ...(view.crm ? { crm: view.crm } : {}),
      });
    }
    return { page, continueCursor: result.continueCursor, isDone: result.isDone };
  },
});

function mayBeCandidate(conversation: Doc<"comma_conversations">, state: Doc<"comma_conversation_state"> | null, now: number): boolean {
  const platform = conversation.platform ?? "imessage";
  const { flags } = conversationFlags(ruledOf(conversation),
    state ?? undefined, conversation.lastMessage ?? null, conversation.lastMessageAt, 0);
  return todayCandidateState({ platform, flags, known: true, isSpam: conversation.isSpam, bulk: conversation.gmail?.bulk,
    lastMessageAt: conversation.lastMessageAt }, now) !== null;
}

/** building(attempt) → done or failed. A replay of the outcome that already landed answers true and writes nothing. */
export const todayFinish = internalMutation({
  args: {
    day: v.string(),
    attempt: v.number(),
    outcome: v.union(v.object({ ok: v.literal(true), queue: todayQueue }), v.object({ ok: v.literal(false), error: v.string() })),
  },
  returns: v.boolean(),
  handler: async (ctx, { day, attempt, outcome }) => {
    const row = await rowFor(ctx, day);
    if (!row || row.run.attempt !== attempt) return false;
    const { run } = row;
    if (run.status === "done") return outcome.ok;
    if (run.status === "failed") return !outcome.ok;
    if (run.status !== "building") return false;
    const { source, mode } = run;
    if (outcome.ok) {
      await ctx.db.patch(row._id, { run: { status: "done", attempt, source, mode, finishedAt: Date.now() }, queue: outcome.queue });
    } else {
      await ctx.db.patch(row._id, { run: { status: "failed", attempt, source, mode, failedAt: Date.now(), error: outcome.error } });
    }
    return true;
  },
});

/** Scheduled at request and at claim: a live query cannot notice time passing, so a stuck run fails here. */
export const expireRun = internalMutation({
  args: { day: v.string(), attempt: v.number(), status: v.union(v.literal("requested"), v.literal("building")) },
  returns: v.null(),
  handler: async (ctx, { day, attempt, status }) => {
    const row = await rowFor(ctx, day);
    if (!row || row.run.status !== status || row.run.attempt !== attempt) return null;
    await ctx.db.patch(row._id, {
      run: { status: "failed", attempt, source: row.run.source, mode: row.run.mode, failedAt: Date.now(), error: EXPIRED[status] },
    });
    return null;
  },
});
