import type { FunctionReturnType } from "convex/server";
import { matchesFilters } from "@shared/chat-state";
import { TODAY_SETTLE_GROUP, TODAY_TIME_ZONE, todayWindow } from "@shared/today";
import type { ChatSummary, ConversationId } from "@shared/types";
import type { todayApi } from "./convex-api";
import { queueOrder } from "./inbox-model";

type TodayRow = NonNullable<FunctionReturnType<typeof todayApi.get>>;
type TodayQueueRow = NonNullable<TodayRow["queue"]>;
export type TodayRun = TodayRow["run"];
/** update continues the model session; fresh is Regenerate from scratch. */
export type TodayMode = NonNullable<TodayRun["mode"]>;
export type TodayGroup = TodayQueueRow["groups"][number];
export type TodayItem = TodayQueueRow["items"][number];

/** The day's row parsed once per result into lookups keyed by conversationId. */
export interface TodayView {
  day: string;
  dayStart: number;
  run: TodayRun;
  queue: null | {
    snapshotAt: number;
    model: string;
    brief: string;
    groups: readonly TodayGroup[];
    readCount: number;
    /** Every candidate at the snapshot; a queue stored before the count falls back to its To review. */
    candidateCount: number;
    items: ReadonlyMap<string, TodayItem>;
    openAtSnapshot: ReadonlySet<string>;
    /** The model session the queue came from; null on a queue built before sessions. */
    session: TodayQueueRow["session"] | null;
  };
  cleared: ReadonlyMap<string, number>;
}

export function toTodayView(row: FunctionReturnType<typeof todayApi.get>): TodayView | null {
  if (!row) return null;
  const { queue } = row;
  return {
    day: row.day,
    dayStart: row.dayStart,
    run: row.run,
    queue: queue && {
      snapshotAt: queue.snapshotAt, model: queue.model, brief: queue.brief, groups: queue.groups, readCount: queue.readCount,
      candidateCount: queue.candidateCount ?? queue.openAtSnapshot.length,
      items: new Map(queue.items.map((item) => [item.conversationId as string, item])),
      openAtSnapshot: new Set(queue.openAtSnapshot),
      session: queue.session ?? null,
    },
    cleared: new Map(row.cleared.map(({ conversationId, at }) => [conversationId as string, at])),
  };
}

export type TodayPlace =
  | { at: "ranked"; rank: number; group: string; reason: string }
  /** Queued, then handled: its rank stays as a gap. */
  | { at: "done"; rank: number; group: string; reason: string }
  | { at: "new" }
  | { at: "below" }
  | { at: "settled"; clearedAt: number }
  | { at: "out" };

/**
 * Where one live chat sits today. The list, the tab count, the header and the strip all read this.
 *
 * needsYou = known && flags.unresponded (message-based; an agent chat alone never counts).
 * handled  = cleared since the build's snapshot.
 *
 *   queued, To review at build:  needsYou && !handled → ranked | needsYou → new | else → done
 *   queued, Waiting at build:    waiting && !handled → ranked  | needsYou → new | else → done
 *   queued to settle, changed:   where ranked would be → new, so Settle all never dismisses a message the build never read
 *   not queued, needsYou:        To review at build && !handled → below | else → new
 *   otherwise:                   cleared today → settled | else → out
 */
export function classifyToday(view: TodayView | null | undefined, chat: ChatSummary): TodayPlace {
  const id = chat.conversationId;
  const known = matchesFilters(chat, "all", "known");
  const clearedAt = id === undefined ? undefined : view?.cleared.get(id);
  const queue = view?.queue;
  const needsYou = known && chat.flags.unresponded;
  if (queue && id !== undefined) {
    const handled = clearedAt !== undefined && clearedAt >= queue.snapshotAt;
    const wasOpen = queue.openAtSnapshot.has(id);
    const item = queue.items.get(id);
    if (item) {
      const { rank, group, reason } = item;
      if (!handled && (wasOpen ? needsYou : known && chat.flags.waiting)) {
        return group === TODAY_SETTLE_GROUP && !unchangedSinceBuild(item, chat) ? { at: "new" } : { at: "ranked", rank, group, reason };
      }
      return needsYou ? { at: "new" } : { at: "done", rank, group, reason };
    }
    if (needsYou) return wasOpen && !handled ? { at: "below" } : { at: "new" };
  }
  return known && clearedAt !== undefined ? { at: "settled", clearedAt } : { at: "out" };
}

/** An item stored before anchors were never counts as unchanged. */
const unchangedSinceBuild = (item: TodayItem, chat: ChatSummary): boolean => item.anchor !== undefined && chat.lastMessage?.guid === item.anchor;

/**
 * What Settle all may write: the rows still ranked in the settle group, each with the message the build read. A held
 * row that is already handled only displays there, and authorizes nothing.
 */
export function settleAllTargets(view: TodayView | null | undefined, chats: readonly ChatSummary[]): { chat: ChatSummary; anchor: string }[] {
  return chats.flatMap((chat) => {
    const item = chat.conversationId === undefined ? undefined : view?.queue?.items.get(chat.conversationId);
    const place = classifyToday(view, chat);
    return item?.anchor !== undefined && place.at === "ranked" && place.group === TODAY_SETTLE_GROUP && unchangedSinceBuild(item, chat)
      ? [{ chat, anchor: item.anchor }]
      : [];
  });
}

export type TodaySectionKey = "new" | `group:${string}` | "talk" | "below" | "settled" | "fallback";

export interface TodayRowEntry {
  chat: ChatSummary;
  rank: number | null;
  reason: string | null;
}

export interface TodaySection {
  key: TodaySectionKey;
  label: string;
  detail: string | null;
  tone: "fresh" | null;
  /** Starts folded: groups after the one being worked, New since while a group is open, Below the line, Settled today. */
  foldable: boolean;
  /** Who is inside a folded New since. */
  preview?: string;
  rows: TodayRowEntry[];
}

export interface TodayPlan {
  /** fallback: no queue today, so one To review section in its usual order. */
  mode: "queue" | "fallback";
  sections: TodaySection[];
  /** Ranked plus New since. */
  toGo: number;
  newSince: number;
  /** Known conversations with a clear since the day began; a Regenerate never resets it. */
  settled: number;
}

export function todayTime(at: number): string {
  return new Date(at).toLocaleTimeString("en-US", { timeZone: TODAY_TIME_ZONE, hour: "numeric", minute: "2-digit" });
}

export function todayDate(at: number): string {
  return new Date(at).toLocaleDateString("en-US", { timeZone: TODAY_TIME_ZONE, weekday: "long", month: "short", day: "numeric" });
}

const NEW_DETAIL = "Arrived after the queue was built. Newest first, not ranked. Update ranks them in.";
const BELOW_DETAIL = "To review threads left out today: closed loops, low stakes.";
const TALK_DETAIL = "Talk items due today or overdue.";

const entry = (chat: ChatSummary): TodayRowEntry => ({ chat, rank: null, reason: null });
const newestFirst = (a: ChatSummary, b: ChatSummary) => (b.lastMessage?.dateCreated ?? 0) - (a.lastMessage?.dateCreated ?? 0);

const SETTLE_KEY: TodaySectionKey = `group:${TODAY_SETTLE_GROUP}`;

/**
 * One chunk at a time: the settle sweep, then the first group with work left, open. New since waits folded under
 * it, naming who wrote, so an arrival never jumps the queue; with no group left to protect, it shows. Later groups
 * fold until their turn. Runs again after a filter narrows the plan, so the open group is one the filter kept.
 */
export function chunkToday(sections: readonly TodaySection[]): TodaySection[] {
  const isGroup = (section: TodaySection) => section.key.startsWith("group:") && section.key !== SETTLE_KEY;
  const [current, ...later] = sections.filter(isGroup);
  const fresh = sections.filter((section) => section.key === "new").map((section): TodaySection => {
    const names = section.rows.slice(0, 2).map((row) => row.chat.displayName).join(", ") + (section.rows.length > 2 ? ` +${section.rows.length - 2}` : "");
    return current ? { ...section, foldable: true, preview: names } : { key: section.key, label: section.label, detail: section.detail, tone: section.tone, foldable: false, rows: section.rows };
  });
  return [
    ...sections.filter((section) => section.key === SETTLE_KEY),
    ...(current ? [{ ...current, foldable: false }] : []),
    ...fresh,
    ...later.map((section) => ({ ...section, foldable: true })),
    ...sections.filter((section) => section.key !== "new" && !section.key.startsWith("group:")),
  ];
}

/** Conversations with a talk item due by today that no other section shows, earliest due first. */
function talkSection(chats: readonly ChatSummary[], elsewhere: readonly ChatSummary[], now: number): TodaySection[] {
  const today = todayWindow(now).day;
  const shown = new Set(elsewhere.map((chat) => chat.conversationId));
  const rows = chats.filter((chat) => chat.talk?.due !== undefined && chat.talk.due <= today && !shown.has(chat.conversationId))
    .sort((a, b) => a.talk!.due!.localeCompare(b.talk!.due!));
  return rows.length ? [{ key: "talk", label: "To talk to", detail: TALK_DETAIL, tone: null, foldable: false, rows: rows.map((chat) => ({ chat, rank: null, reason: chat.talk!.why })) }] : [];
}

/**
 * Buckets classifyToday over the directory. A held conversation that was handled keeps its slot (the desktop hold):
 * a ranked one stays at its rank, and one held from New since or Below the line stays in `heldSection`. A held row
 * that is no longer open never counts toward toGo. Talk items due by today follow the ranked groups and count toward it.
 */
export function planToday(
  view: TodayView | null | undefined,
  chats: readonly ChatSummary[],
  opts: { held: ConversationId | null; heldSection?: TodaySectionKey; now?: number },
): TodayPlan {
  const now = opts.now ?? Date.now();
  const settled = view ? chats.filter((chat) => chat.conversationId !== undefined && view.cleared.has(chat.conversationId) && matchesFilters(chat, "all", "known")).length : 0;
  const queue = view?.queue;
  if (!queue) {
    const open = new Set(chats.filter((chat) => matchesFilters(chat, "unresponded", "known")));
    const rows = queueOrder(chats.filter((chat) => chat.conversationId === opts.held || open.has(chat))).map(entry);
    const sections: TodaySection[] = rows.length ? [{ key: "fallback", label: "To review", detail: null, tone: null, foldable: false, rows }] : [];
    const talk = talkSection(chats, rows.map((row) => row.chat), now);
    return { mode: "fallback", sections: [...sections, ...talk], toGo: open.size + (talk[0]?.rows.length ?? 0), newSince: 0, settled };
  }

  const ranked = new Map<string, TodayRowEntry[]>();
  const fresh: ChatSummary[] = [];
  const below: ChatSummary[] = [];
  const done: { chat: ChatSummary; clearedAt: number }[] = [];
  let rankedCount = 0;
  let heldFresh = 0;
  for (const chat of chats) {
    const place = classifyToday(view, chat);
    if ((place.at === "settled" || place.at === "out") && chat.conversationId === opts.held) {
      if (opts.heldSection === "new") {
        fresh.push(chat);
        heldFresh++;
        continue;
      }
      if (opts.heldSection === "below") {
        below.push(chat);
        continue;
      }
    }
    switch (place.at) {
      case "done":
        if (chat.conversationId !== opts.held) break;
      // falls through: the held row stays where it was ranked
      case "ranked": {
        const rows = ranked.get(place.group) ?? [];
        rows.push({ chat, rank: place.rank, reason: place.reason });
        ranked.set(place.group, rows);
        if (place.at === "ranked") rankedCount++;
        break;
      }
      case "new":
        fresh.push(chat);
        break;
      case "below":
        below.push(chat);
        break;
      case "settled":
        done.push({ chat, clearedAt: place.clearedAt });
        break;
      case "out":
        break;
    }
  }
  const sections: TodaySection[] = [];
  if (fresh.length) {
    sections.push({ key: "new", label: `New since ${todayTime(queue.snapshotAt)}`, detail: NEW_DETAIL, tone: "fresh", foldable: false, rows: fresh.sort(newestFirst).map(entry) });
  }
  for (const group of queue.groups) {
    const rows = ranked.get(group.id)?.sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
    if (!rows?.length) continue;
    const key: TodaySectionKey = `group:${group.id}`;
    // The settle group leads the list, so its ranks (the queue's last) would read out of order: it shows none.
    sections.push({ key, label: group.title, detail: group.context || null, tone: null, foldable: false, rows: key === SETTLE_KEY ? rows.map((row) => ({ ...row, rank: null })) : rows });
  }
  const talk = talkSection(chats, [...sections.flatMap((section) => section.rows.map((row) => row.chat)), ...below, ...done.map(({ chat }) => chat)], now);
  sections.push(...talk);
  if (below.length) sections.push({ key: "below", label: "Below the line", detail: BELOW_DETAIL, tone: null, foldable: true, rows: queueOrder(below).map(entry) });
  if (done.length) {
    sections.push({ key: "settled", label: "Settled today", detail: null, tone: null, foldable: true, rows: done.sort((a, b) => b.clearedAt - a.clearedAt).map(({ chat }) => entry(chat)) });
  }
  return { mode: "queue", sections: chunkToday(sections), toGo: rankedCount + fresh.length - heldFresh + (talk[0]?.rows.length ?? 0), newSince: fresh.length - heldFresh, settled };
}

/**
 * Where auto-advance goes: the rows showing. The folded groups' rows join once the open group is down to its last
 * row, so finishing a group moves on to the next one, and an unfinished group keeps the advance inside it. New since,
 * Below the line and Settled today join only once opened.
 */
export function advanceOrder(plan: TodayPlan, openFolds: ReadonlySet<TodaySectionKey>): ChatSummary[] {
  const isGroup = (section: TodaySection) => section.key.startsWith("group:") && section.key !== SETTLE_KEY;
  const finishing = (plan.sections.find((section) => isGroup(section) && !section.foldable)?.rows.length ?? 0) <= 1;
  return plan.sections.flatMap((section) =>
    !section.foldable || openFolds.has(section.key) || (finishing && isGroup(section)) ? section.rows.map((row) => row.chat) : []);
}

/** A build in flight, and which kind, so the header can say Updating or Regenerating. */
export type TodayBusy = { state: "queued" | "building"; mode: TodayMode };

export type TodayHeader =
  | { kind: "loading" }
  | { kind: "unbuilt"; busy: TodayBusy | null }
  | { kind: "failed"; error: string; failedAt: number; busy: TodayBusy | null }
  | {
      kind: "queue"; builtAt: number; model: string; readCount: number; candidateCount: number; queued: number; brief: string;
      settled: number; toGo: number; cleared: boolean; newSince: number; busy: TodayBusy | null;
      /** When the session this Update continued began; null after a fresh build. */
      sessionFrom: number | null;
      /** A failed Update or Regenerate over a good queue, as the header shows it. */
      lastError: string | null;
    };

const MODEL_LABELS: Record<string, string> = { "claude-opus-5-5": "Opus 5.5" };
export const modelLabel = (model: string): string => MODEL_LABELS[model] ?? model;

const modeOf = (run: TodayRun): TodayMode => run.mode ?? "fresh";

function busyOf(run: TodayRun): TodayBusy | null {
  if (run.status !== "requested" && run.status !== "building") return null;
  return { state: run.status === "requested" ? "queued" : "building", mode: modeOf(run) };
}

const BUSY_COPY: Record<TodayMode, { label: string; meta: string }> = {
  update: { label: "Updating", meta: "Checking what changed with Opus 5.5…" },
  fresh: { label: "Regenerating", meta: "Reading threads with Opus 5.5…" },
};

/** The header's button label and meta line while a build runs. */
export const busyCopy = (busy: TodayBusy): { label: string; meta: string } => BUSY_COPY[busy.mode];

const shortDate = (at: number): string => new Date(at).toLocaleDateString("en-US", { timeZone: TODAY_TIME_ZONE, month: "short", day: "numeric" });

/** The idle meta line: when the queue was built or updated, the session an Update continued, and what was read. */
/** The card's meta line: when the queue was built, or last updated. */
export function builtLine(header: Extract<TodayHeader, { kind: "queue" }>): string {
  return `${header.sessionFrom === null ? "Built" : "Updated"} ${todayTime(header.builtAt)}`;
}

/** How the queue was built, for the Update menu and the meta line's tooltip: the session, the model and what it read. */
export function buildDetail(header: Extract<TodayHeader, { kind: "queue" }>): string {
  const { sessionFrom } = header;
  const session = sessionFrom === null ? []
    : [`Session from ${todayWindow(sessionFrom).day === todayWindow(header.builtAt).day ? todayTime(sessionFrom) : shortDate(sessionFrom)}`];
  return [...session, header.model, `read ${header.readCount} of ${header.candidateCount} threads`].join(" · ");
}

export function todayHeader(view: TodayView | null | undefined, plan: TodayPlan): TodayHeader {
  if (view === undefined) return { kind: "loading" };
  if (view === null) return { kind: "unbuilt", busy: null };
  const { run, queue } = view;
  const busy = busyOf(run);
  if (!queue) {
    return run.status === "failed"
      ? { kind: "failed", error: run.error, failedAt: run.failedAt, busy }
      : { kind: "unbuilt", busy };
  }
  return {
    kind: "queue", builtAt: queue.snapshotAt, model: modelLabel(queue.model), readCount: queue.readCount, candidateCount: queue.candidateCount,
    queued: queue.items.size, brief: queue.brief, settled: plan.settled, toGo: plan.toGo,
    cleared: plan.toGo - plan.newSince === 0, newSince: plan.newSince, busy,
    sessionFrom: queue.session && queue.session.updates > 0 ? queue.session.startedAt : null,
    lastError: run.status === "failed" ? `${modeOf(run) === "update" ? "Update" : "Regenerate"} failed: ${run.error}` : null,
  };
}
