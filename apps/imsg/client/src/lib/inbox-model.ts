import { agentAttention, WANTS_YOU, type AgentAttention } from "@shared/agent-attention";
import { computeCounts, isSettled, matchesFilters } from "@shared/chat-state";
import type Ionicons from "@expo/vector-icons/Ionicons";
import type { FunctionReturnType } from "convex/server";
import type { ComponentProps } from "react";
import { liveThoughtLine } from "@/components/agent/vendor/live-thought-line";
import type { AgentChatSummary } from "./agent-api";
import type { talkItemsApi } from "./convex-api";
import { chunkToday, type TodayPlan, type TodaySectionKey } from "./today";
import { todayWindow } from "@shared/today";
import { conversationRoute } from "@shared/imessage";
import { platformBadge, platformServiceBadges, PROFILES, type PlatformBadge } from "@shared/platform-profile";
import type { ChatSummary, ConversationId, Platform, StateCounts, StateFilter, TypeFilter } from "@shared/types";

/** The two lenses the workspace owns: which queue, and whose conversations. */
export interface InboxFilters {
  state: StateFilter;
  type: TypeFilter;
}

/**
 * The unfiltered view. "Known" is the default rather than "Everyone" because
 * Everyone now genuinely means everyone, screened conversations included.
 */
export const DEFAULT_INBOX_FILTERS: InboxFilters = {
  state: "all",
  type: "known",
};

export function isDefaultStateLens(state: StateFilter): boolean {
  return state === DEFAULT_INBOX_FILTERS.state;
}

export function isDefaultTypeLens(type: TypeFilter): boolean {
  return type === DEFAULT_INBOX_FILTERS.type;
}

export function resetInboxFilters(): InboxFilters {
  return { ...DEFAULT_INBOX_FILTERS };
}

export interface InboxView {
  readonly id: StateFilter;
  readonly label: string;
  /** The heading when it differs from the label ("All messages"). */
  readonly title?: string;
  readonly icon: ComponentProps<typeof Ionicons>["name"];
  /** "turn" colors a count above zero (the app badge's), "plain" grays it; null means no count, for unbounded archives. */
  readonly count: "turn" | "plain" | null;
  /** What the view says when nothing is in it and no filter or search narrows it. */
  readonly empty: string;
}

/** Every view of the Messages list, in list order. A new view is one row here. */
export const VIEWS: readonly InboxView[] = [
  { id: "today", label: "Today", icon: "sunny-outline", count: "turn", empty: "Nothing queued for today" },
  { id: "unresponded", label: "To review", icon: "chatbubble-ellipses-outline", count: "turn", empty: "Nothing to review" },
  { id: "waiting", label: "Waiting", icon: "hourglass-outline", count: "plain", empty: "Nobody owes you a reply" },
  { id: "unread", label: "Unread", icon: "ellipse-outline", count: "plain", empty: "Nothing unread" },
  { id: "snoozed", label: "Snoozed", icon: "time-outline", count: "plain", empty: "Nothing snoozed" },
  { id: "drafts", label: "Drafts", icon: "document-text-outline", count: "plain", empty: "No drafts" },
  { id: "talk", label: "To talk to", icon: "people-outline", count: "plain", empty: "Nobody to talk to" },
  { id: "agents", label: "Agents", icon: "sparkles-outline", count: "plain", empty: "No agent chats" },
  { id: "all", label: "All", title: "All messages", icon: "file-tray-full-outline", count: null, empty: "No conversations" },
  { id: "settled", label: "Settled", icon: "checkmark-done-outline", count: null, empty: "Nothing settled" },
];

export function viewOf(id: StateFilter): InboxView {
  return VIEWS.find((view) => view.id === id)!;
}

/** The ⌘ chord that opens a view, in VIEWS order. Only the first nine views have one. */
export function viewShortcut(id: StateFilter): string | undefined {
  const index = VIEWS.findIndex((view) => view.id === id);
  return index >= 0 && index < 9 ? `⌘${index + 1}` : undefined;
}

export type OpenTalkPerson = FunctionReturnType<typeof talkItemsApi.listOpenPeople>[number];

/** Person-only talk items belong to known 1:1 contacts without a conversation yet. */
export function includeTalkPeople(type: TypeFilter, refine?: RefineContext): boolean {
  if (type === "group" || type === "unknown") return false;
  if (!refine) return true;
  const r = refine.refinements;
  return r.service === "any" && r.time === "any" && r.priority === "any" && r.tags.length === 0 && r.only.length === 0;
}

/**
 * Every view's count, each under its own People filter (`typeOf`), the one opening the view restores, so a count
 * never depends on which view is on screen. Today counts its plan's `toGo`.
 */
export function viewCounts(
  chats: readonly ChatSummary[],
  base: StateCounts,
  toGo: number,
  typeOf: (id: StateFilter) => TypeFilter,
  talkPeopleCount = 0,
): StateCounts {
  const byType = new Map<TypeFilter, StateCounts>();
  const counts: StateCounts = { ...base, today: toGo };
  for (const { id } of VIEWS) {
    if (id === "today") continue;
    const type = typeOf(id);
    const typed = byType.get(type) ?? computeCounts([...chats], type);
    byType.set(type, typed);
    counts[id] = typed[id] + (id === "talk" && includeTalkPeople(type) ? talkPeopleCount : 0);
  }
  return counts;
}

/** Any conversation, one platform's ("imessage"), or one of its services' ("imessage:SMS"). */
export type ServiceFilter = "any" | Platform | `${Platform}:${string}`;
export type TimeRange = "any" | "today" | "week" | "month";
export type PriorityLevel = "any" | "high" | "medium" | "low";
export type OnlyKey = "attachments" | "links" | "pinned" | "favorites";
export type IncludeKey = "settled" | "scheduled";

/** Everything the filter popover narrows or widens, per lens. People rides InboxFilters.type. */
export interface Refinements {
  service: ServiceFilter;
  time: TimeRange;
  priority: PriorityLevel;
  tags: readonly string[];
  only: readonly OnlyKey[];
  include: readonly IncludeKey[];
  /** Oldest first: age groups and the conversations in each run oldest to newest. Absent means newest first. */
  oldestFirst?: boolean;
}

export const DEFAULT_REFINEMENTS: Refinements = {
  service: "any",
  time: "any",
  priority: "any",
  tags: [],
  only: [],
  include: [],
};

export const PEOPLE_LABELS: Record<TypeFilter, string> = {
  all: "Anyone",
  known: "Known contacts",
  unknown: "Unknown",
  group: "Groups",
  dm: "One-to-one",
};

/** The lens as a heading. It names People whenever it is off its default, so "All messages" never hides a filter. */
export function desktopInboxTitle(filters: InboxFilters): string {
  const view = viewOf(filters.state);
  const state = view.title ?? view.label;
  return isDefaultTypeLens(filters.type) ? state : `${state} · ${PEOPLE_LABELS[filters.type]}`;
}

export const PEOPLE_ORDER: readonly TypeFilter[] = ["all", "known", "unknown", "group", "dm"];

export interface ServiceOption {
  value: ServiceFilter;
  label: string;
  badge?: PlatformBadge;
}

const PLATFORMS = Object.keys(PROFILES) as Platform[];

/**
 * The Service dropdown over the platforms the inbox holds: each platform, then its services when it has more than one.
 * A lone platform lists only its services, as "Any service" already covers it. An inbox with no conversations yet lists
 * iMessage's.
 */
export function serviceOptions(present: readonly Platform[]): ServiceOption[] {
  const platforms = present.length ? PLATFORMS.filter((platform) => present.includes(platform)) : ["imessage" as const];
  return [
    { value: "any", label: "Any service" },
    ...platforms.flatMap((platform): ServiceOption[] => {
      const badges = platformServiceBadges(platform);
      const services = badges.map((badge) => ({ value: `${platform}:${badge.label}` as const, label: badge.label, badge }));
      if (platforms.length === 1) return services;
      if (badges.length === 1) return [{ value: platform, label: PROFILES[platform].name, badge: badges[0] }];
      // Named by what it covers, so it never reads the same as its first service.
      const label = badges.map((badge) => badge.label).join(" & ");
      return [{ value: platform, label, badge: { label, color: "icon", glyph: badges[0]?.glyph ?? "dot" } }, ...services];
    }),
  ];
}

export function platformsInUse(chats: readonly Pick<ChatSummary, "route">[]): Platform[] {
  return [...new Set(chats.map((chat) => chat.route.platform))];
}

/** Every option any inbox can show, for reading a stored filter and its label. */
export const SERVICE_OPTIONS: readonly ServiceOption[] = serviceOptions(PLATFORMS);

export function serviceFilterLabel(value: ServiceFilter): string {
  return SERVICE_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

/** A stored Service filter. One saved before platforms names a bare iMessage service ("SMS"). */
export function parseServiceFilter(raw: unknown): ServiceFilter {
  if (raw === "iMessage" || raw === "SMS") return `imessage:${raw}`;
  const exact = SERVICE_OPTIONS.find((option) => option.value === raw)?.value;
  // A one-service platform is listed by its platform alone, so one stored by its service ("slack:Slack") reads as that.
  return exact ?? (typeof raw === "string" ? SERVICE_OPTIONS.find((option) => option.value === raw.split(":")[0])?.value : undefined) ?? "any";
}
export const TIME_LABELS: Record<TimeRange, string> = {
  any: "Any time",
  today: "Today",
  week: "Last 7 days",
  month: "Last 30 days",
};
export const PRIORITY_LABELS: Record<PriorityLevel, string> = {
  any: "Any priority",
  high: "High",
  medium: "Medium",
  low: "Low",
};
export const ONLY_LABELS: Record<OnlyKey, string> = {
  attachments: "Has attachments",
  links: "Has links",
  pinned: "Pinned",
  favorites: "Favorites",
};
export const INCLUDE_LABELS: Record<IncludeKey, string> = {
  settled: "Settled",
  scheduled: "Has a scheduled message",
};

const DAY = 86_400_000;
const LINK = /\bhttps?:\/\/|\bwww\.[a-z0-9-]+\.[a-z]/i;

/** Whether the conversation's primary chat is on the filter's platform and service. RCS draws green, so it reads as SMS. */
function matchesService(chat: ChatSummary, filter: ServiceFilter): boolean {
  if (filter === "any") return true;
  const route = conversationRoute(chat);
  return filter === route.platform || filter === `${route.platform}:${platformBadge(route).label}`;
}

/** CRM priority is P1-P5 with one highest: P1-P2 high, P3 medium, P4-P5 low. */
export function priorityLevel(priority: number | undefined): Exclude<PriorityLevel, "any"> | null {
  if (priority === undefined) return null;
  return priority <= 2 ? "high" : priority === 3 ? "medium" : "low";
}

function startOfDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function inTime(at: number, range: TimeRange, now: number): boolean {
  switch (range) {
    case "any":
      return true;
    case "today":
      return at >= startOfDay(now);
    case "week":
      return now - at <= 7 * DAY;
    case "month":
      return now - at <= 30 * DAY;
  }
}

// ponytail: attachments and links read the last message only; a per-conversation
// flag in the Convex view would cover the whole history.
const ONLY: Record<OnlyKey, (chat: ChatSummary) => boolean> = {
  attachments: (chat) => chat.lastMessage?.hasAttachments === true,
  links: (chat) => LINK.test(chat.lastMessage?.text ?? ""),
  pinned: (chat) => chat.flags.pinned,
  favorites: (chat) => chat.crm?.is_favorite === true,
};

export interface RefineContext {
  refinements: Refinements;
  /** Conversations with a pending scheduled message. */
  scheduled: ReadonlySet<ConversationId>;
  now: number;
}

function hasScheduled(chat: ChatSummary, scheduled: ReadonlySet<ConversationId>): boolean {
  return scheduled.has(chat.conversationId);
}

/** The narrowing half: every control except Also include. */
function narrows(chat: ChatSummary, r: Refinements, now: number): boolean {
  if (!matchesService(chat, r.service)) return false;
  if (r.time !== "any" && !inTime(chat.lastMessage?.dateCreated ?? 0, r.time, now)) return false;
  if (r.priority !== "any" && priorityLevel(chat.crm?.priority) !== r.priority) return false;
  if (r.tags.length > 0 && !r.tags.some((tag) => chat.crm?.tags?.includes(tag))) return false;
  return r.only.every((key) => ONLY[key](chat));
}

/** Also include widens the lens with conversations it normally hides, within the People lens. */
function included(chat: ChatSummary, type: TypeFilter, ctx: RefineContext): boolean {
  if (!matchesFilters(chat, "all", type)) return false;
  return ctx.refinements.include.some((key) =>
    key === "settled" ? isSettled(chat) : hasScheduled(chat, ctx.scheduled),
  );
}

export interface FilterChip {
  key: string;
  /** A multi-value control's key, set before the value ("Tag Showcase"). */
  prefix?: string;
  label: string;
  remove: (filters: InboxFilters, r: Refinements) => { filters: InboxFilters; refinements: Refinements };
}

/** One chip per active control value, in popover order. The filter icon's badge is its length. */
export function activeChips(filters: InboxFilters, r: Refinements): FilterChip[] {
  const chips: FilterChip[] = [];
  const keep = (next: Partial<Refinements>) => (f: InboxFilters, cur: Refinements) => ({ filters: f, refinements: { ...cur, ...next } });
  if (!isDefaultTypeLens(filters.type)) {
    chips.push({ key: "people", label: PEOPLE_LABELS[filters.type], remove: (f, cur) => ({ filters: { ...f, type: DEFAULT_INBOX_FILTERS.type }, refinements: cur }) });
  }
  if (r.service !== "any") chips.push({ key: "service", label: serviceFilterLabel(r.service), remove: keep({ service: "any" }) });
  if (r.time !== "any") chips.push({ key: "time", label: TIME_LABELS[r.time], remove: keep({ time: "any" }) });
  if (r.priority !== "any") chips.push({ key: "priority", prefix: "Priority", label: PRIORITY_LABELS[r.priority], remove: keep({ priority: "any" }) });
  for (const tag of r.tags) {
    chips.push({ key: `tag-${tag}`, prefix: "Tag", label: tag, remove: (f, cur) => ({ filters: f, refinements: { ...cur, tags: cur.tags.filter((t) => t !== tag) } }) });
  }
  for (const key of r.only) {
    chips.push({ key: `only-${key}`, label: ONLY_LABELS[key], remove: (f, cur) => ({ filters: f, refinements: { ...cur, only: cur.only.filter((k) => k !== key) } }) });
  }
  for (const key of r.include) {
    chips.push({ key: `include-${key}`, label: INCLUDE_LABELS[key], remove: (f, cur) => ({ filters: f, refinements: { ...cur, include: cur.include.filter((k) => k !== key) } }) });
  }
  if (r.oldestFirst) chips.push({ key: "order", label: "Oldest first", remove: keep({ oldestFirst: false }) });
  return chips;
}

/** A saved view's default name: its chips, in order. */
export function viewName(filters: InboxFilters, r: Refinements): string {
  return activeChips(filters, r).map((chip) => (chip.prefix ? `${chip.prefix} ${chip.label}` : chip.label)).join(", ") || "All filters off";
}

export function toggled<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/** Every CRM tag in use across the conversations, sorted, for the Tags dropdown. */
export function tagsInUse(chats: readonly ChatSummary[]): string[] {
  return [...new Set(chats.flatMap((chat) => chat.crm?.tags ?? []))].sort();
}

export type InboxRow =
  | {
      kind: "section"; key: string; label: string; count: number;
      /** Today's group context line. */
      detail?: string | null;
      tone?: "fresh" | null;
      /** A foldable Today section; a closed one renders without its chats. */
      fold?: { key: TodaySectionKey; open: boolean } | null;
      /** Who is inside a folded New since. */
      preview?: string;
    }
  | { kind: "chat"; key: string; chat: ChatSummary; today?: { rank: number | null; reason: string | null } }
  | { kind: "talk-person"; key: string; person: OpenTalkPerson };

export interface InboxNavigationEntry {
  chat: ChatSummary;
  /** Position in `rows`, the rendered list, so scrollToIndex lands on the chat. */
  index: number;
}

export interface InboxModel {
  /** Conversations in rendered order: age groups, each in queueOrder. */
  listChats: ChatSummary[];
  /** The rendered list: Today / This week / Older section rows around the chats. */
  rows: InboxRow[];
  /** Every navigable conversation in rendered order, the single source of keyboard order. */
  navigationEntries: InboxNavigationEntry[];
}

/** The lens order within one age group: pinned, then CRM priority 1-2, then newest first (or oldest first). */
export function queueOrder(chats: readonly ChatSummary[], oldestFirst = false): ChatSummary[] {
  const rank = (chat: ChatSummary): number =>
    chat.flags.pinned ? 0 : chat.crm?.priority !== undefined && chat.crm.priority <= 2 ? 1 : 2;
  const direction = oldestFirst ? -1 : 1;
  return [...chats].sort((a, b) =>
    rank(a) - rank(b) || direction * ((b.lastMessage?.dateCreated ?? 0) - (a.lastMessage?.dateCreated ?? 0)));
}

const AGE_GROUPS = ["Today", "This week", "Older"] as const;

function ageGroup(at: number, now: number): (typeof AGE_GROUPS)[number] {
  if (at >= startOfDay(now)) return "Today";
  return now - at <= 7 * DAY ? "This week" : "Older";
}

/** Splits recency-ordered chats into age sections with counts; empty sections are omitted. */
export function groupByAge(chats: readonly ChatSummary[], now: number, oldestFirst = false): InboxRow[] {
  const buckets = new Map<string, ChatSummary[]>(AGE_GROUPS.map((g) => [g, []]));
  for (const chat of chats) buckets.get(ageGroup(chat.lastMessage?.dateCreated ?? 0, now))?.push(chat);
  return (oldestFirst ? AGE_GROUPS.toReversed() : AGE_GROUPS).flatMap((label): InboxRow[] => {
    const group = buckets.get(label) ?? [];
    if (group.length === 0) return [];
    return [
      { kind: "section", key: `section-${label}`, label, count: group.length },
      ...queueOrder(group, oldestFirst).map(
        (chat): InboxRow => ({ kind: "chat", key: chat.conversationId, chat }),
      ),
    ];
  });
}

/** The entry `delta` steps from the selected chat, clamped to the ends.
 * Unknown/absent selection resolves to the first entry. */
export function nextNavigationTarget(
  entries: readonly InboxNavigationEntry[],
  selected: ConversationId | undefined,
  delta: -1 | 1,
): InboxNavigationEntry | null {
  if (entries.length === 0) return null;
  const idx = entries.findIndex((e) => e.chat.conversationId === selected);
  if (idx === -1) return entries[0] ?? null;
  return entries[Math.max(0, Math.min(entries.length - 1, idx + delta))] ?? null;
}

/** After `conversationId` leaves the view, the neighbor to glide onto:
 * the next entry, else the previous, else nothing. */
export function neighborAfterRemoval(
  entries: readonly InboxNavigationEntry[],
  conversationId: ConversationId,
): InboxNavigationEntry | null {
  const idx = entries.findIndex((e) => e.chat.conversationId === conversationId);
  if (idx === -1) return null;
  return entries[idx + 1] ?? entries[idx - 1] ?? null;
}

/**
 * The conversations a lens shows under its refinements, before grouping.
 * Search is a MODE that supersedes every lens and refinement.
 */
export function filterInbox(
  chats: readonly ChatSummary[],
  filters: InboxFilters,
  searchQuery: string,
  /** Chat GUIDs whose deeper message history matched the query (server search). */
  deepMatches?: ReadonlySet<ConversationId>,
  /** Frozen browse membership (useChats' triage freeze). When provided, blank-
   * query browsing selects EXACTLY these guids as the lens base, so live
   * flag changes cannot evict rows mid-triage. */
  browseIds?: ReadonlySet<ConversationId>,
  refine?: RefineContext,
): ChatSummary[] {
  if (searchQuery.trim().length > 0) return chats.filter((chat) => searchMatch(chat, searchQuery, deepMatches) !== null);
  return chats.filter((chat) => {
    const base = browseIds ? browseIds.has(chat.conversationId) : matchesFilters(chat, filters.state, filters.type);
    if (!refine) return base;
    if (!base && !included(chat, filters.type, refine)) return false;
    return narrows(chat, refine.refinements, refine.now);
  });
}

/** How a conversation matches a search: by its name or a number ("name"), or only by message text. */
export function searchMatch(chat: ChatSummary, searchQuery: string, deepMatches?: ReadonlySet<ConversationId>): "name" | "message" | null {
  const needle = searchQuery.trim().toLowerCase();
  const needleDigits = needle.replace(/\D/g, "");
  const byName = chat.displayName.toLowerCase().includes(needle) ||
    // Participants carry FULL names (group display names are first-names-only,
    // so last names would otherwise never match a group) plus raw addresses.
    chat.participants.some(
      (p) =>
        (p.name ?? "").toLowerCase().includes(needle) ||
        p.address.toLowerCase().includes(needle) ||
        (needleDigits.length >= 3 && p.address.replace(/\D/g, "").includes(needleDigits)),
    );
  if (byName) return "name";
  return (chat.lastMessage?.text ?? "").toLowerCase().includes(needle) || deepMatches?.has(chat.conversationId) ? "message" : null;
}

/** Whether a person with only talk items matches a search: by name, email, number, or what an item is about. */
export function talkPersonMatches(person: OpenTalkPerson, searchQuery: string): boolean {
  const needle = searchQuery.trim().toLowerCase();
  const needleDigits = needle.replace(/\D/g, "");
  return [person.displayName, person.phone, person.email, ...person.items.map((item) => item.why)]
    .some((text) => text?.toLowerCase().includes(needle)) ||
    (needleDigits.length >= 3 && (person.phone ?? "").replace(/\D/g, "").includes(needleDigits));
}

/** Search results: name and number matches, then people with only talk items, then conversations that matched only on message text. */
function groupBySearchMatch(
  chats: readonly ChatSummary[],
  searchQuery: string,
  deepMatches?: ReadonlySet<ConversationId>,
  talkPeople: readonly OpenTalkPerson[] = [],
): InboxRow[] {
  const sections = [
    { label: "Conversations", match: "name" },
    { label: "Messages", match: "message" },
  ] as const;
  const people = talkPeople.filter((person) => talkPersonMatches(person, searchQuery));
  const peopleRows: InboxRow[] = people.length === 0 ? [] : [
    { kind: "section", key: "section-search-talk", label: "To talk to", count: people.length },
    ...people.map((person): InboxRow => ({ kind: "talk-person", key: `talk-person:${person.personId}`, person })),
  ];
  const [named = [], messaged = []] = sections.map(({ label, match }): InboxRow[] => {
    const group = chats.filter((chat) => searchMatch(chat, searchQuery, deepMatches) === match);
    return group.length === 0 ? [] : [
      { kind: "section", key: `section-${label}`, label, count: group.length },
      ...queueOrder(group).map((chat): InboxRow => ({ kind: "chat", key: chat.conversationId, chat })),
    ];
  });
  return [...named, ...peopleRows, ...messaged];
}

/** Agents lens: a group per attention, most urgent first, newest agent activity first within each. */
function groupByAttention(chats: readonly ChatSummary[], now: number, oldestFirst = false): InboxRow[] {
  const direction = oldestFirst ? -1 : 1;
  const groups = ATTENTION_ORDER.flatMap((attention): InboxRow[] => {
    const group = chats.filter((chat) => chat.agent?.attention === attention)
      .sort((a, b) => direction * ((b.agent?.activityAt ?? 0) - (a.agent?.activityAt ?? 0)));
    return group.length === 0 ? [] : [
      { kind: "section", key: `section-${attention}`, label: AGENT_ATTENTION[attention].header, count: group.length },
      ...group.map((chat): InboxRow => ({ kind: "chat", key: chat.conversationId, chat })),
    ];
  });
  // Also include can widen the lens with conversations that have no agent chat.
  return [...groups, ...groupByAge(chats.filter((chat) => chat.agent === undefined), now, oldestFirst)];
}

type Talk = NonNullable<ChatSummary["talk"]>;

const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** A due date as the list shows it: "Dec 3". */
export const talkDue = (due: string) => new Date(`${due}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

/** Where a due date falls against Pacific today: the To talk to lens's groups, in order. */
export function talkWhen(due: string | undefined, now: number): "Overdue" | "Today" | "This week" | "Later" | "No date" {
  if (due === undefined) return "No date";
  const today = todayWindow(now).day;
  return due < today ? "Overdue" : due === today ? "Today" : due <= addDays(today, 6) ? "This week" : "Later";
}
const TALK_GROUPS = ["Overdue", "Today", "This week", "Later", "No date"] as const;

/** A To talk to row's line: the first item's why, how many more, and how many bots when more than one. */
export function talkLine(talk: Pick<Talk, "why" | "count" | "bots">): string {
  return [talk.why, talk.count > 1 ? `+${talk.count - 1}` : null, talk.bots.length > 1 ? `${talk.bots.length} bots` : talk.bots[0]]
    .filter(Boolean).join(" · ");
}

/** To talk to lens: a group per due bucket, earliest due first within each, then the newest conversation first. */
function groupByTalk(
  chats: readonly ChatSummary[],
  now: number,
  oldestFirst = false,
  talkPeople: readonly OpenTalkPerson[] = [],
): InboxRow[] {
  const direction = oldestFirst ? -1 : 1;
  type TalkRowEntry = { due: string; sortTime: number; name: string; row: InboxRow };
  const order = (a: TalkRowEntry, b: TalkRowEntry) =>
    direction * (a.due.localeCompare(b.due) || (b.sortTime - a.sortTime) || a.name.localeCompare(b.name));
  const groups = TALK_GROUPS.flatMap((label): InboxRow[] => {
    const chatEntries: TalkRowEntry[] = chats
      .filter((chat) => chat.talk && talkWhen(chat.talk.due, now) === label)
      .map((chat) => ({
        due: chat.talk?.due ?? "",
        sortTime: chat.lastMessage?.dateCreated ?? 0,
        name: chat.displayName,
        row: { kind: "chat", key: chat.conversationId, chat },
      }));
    const personEntries: TalkRowEntry[] = talkPeople
      .filter((person) => talkWhen(person.due, now) === label)
      .map((person) => ({
        due: person.due ?? "",
        sortTime: 0,
        name: person.displayName,
        row: { kind: "talk-person", key: `talk-person:${person.personId}`, person },
      }));
    const group = [...chatEntries, ...personEntries].sort(order);
    return group.length === 0 ? [] : [
      { kind: "section", key: `section-talk-${label}`, label, count: group.length },
      ...group.map((entry) => entry.row),
    ];
  });
  // Also include can widen the lens with conversations that have no talk item.
  return [...groups, ...groupByAge(chats.filter((chat) => chat.talk === undefined), now, oldestFirst)];
}

/**
 * Today under its lens's People and narrowing controls, so a Service filter shows only that service's rows. Also include
 * and Sort stay off: Today has its own Settled section and keeps the build's order. The counts stay the whole plan's,
 * so the tab and the app badge never hide work behind a forgotten filter.
 */
export function narrowToday(plan: TodayPlan, type: TypeFilter, refine: RefineContext): TodayPlan {
  const keep = (chat: ChatSummary) => matchesFilters(chat, "all", type) && narrows(chat, refine.refinements, refine.now);
  let dropped = false;
  const sections = plan.sections.flatMap((section) => {
    const rows = section.rows.filter((row) => keep(row.chat));
    if (rows.length === section.rows.length) return [section];
    dropped = true;
    return rows.length ? [{ ...section, rows }] : [];
  });
  return dropped ? { ...plan, sections: chunkToday(sections) } : plan;
}

/** Every conversation the plan shows, folded sections included. */
export function planChats(plan: TodayPlan): ChatSummary[] {
  return plan.sections.flatMap((section) => section.rows.map((row) => row.chat));
}

/** Today keeps the build's order: no queueOrder or age grouping touches a ranked row. */
function todayRows(plan: TodayPlan, openFolds: ReadonlySet<TodaySectionKey>): InboxRow[] {
  return plan.sections.flatMap((section): InboxRow[] => {
    const open = !section.foldable || openFolds.has(section.key);
    return [
      {
        kind: "section", key: `section-today-${section.key}`, label: section.label, count: section.rows.length,
        detail: section.detail, tone: section.tone, fold: section.foldable ? { key: section.key, open } : null,
        ...(section.preview === undefined ? {} : { preview: section.preview }),
      },
      ...(open ? section.rows.map(({ chat, rank, reason }): InboxRow => ({
        kind: "chat", key: chat.conversationId, chat, today: { rank, reason },
      })) : []),
    ];
  });
}

/** The last row built per key. Bounded by the conversations and sections there are. */
const lastRows = new Map<string, InboxRow>();

function sameRow(left: InboxRow, right: InboxRow): boolean {
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key] ||
    (key !== "chat" && typeof a[key] === "object" && a[key] !== null && JSON.stringify(a[key]) === JSON.stringify(b[key])));
}

/**
 * The previous object for a row that has not changed. Every directory update (a read, a send) rebuilds the
 * model, and a new row object re-rendered its list cell even when the conversation in it was the same.
 */
function keepRow(row: InboxRow): InboxRow {
  const last = lastRows.get(row.key);
  if (last && sameRow(last, row)) return last;
  lastRows.set(row.key, row);
  return row;
}

/** The complete presentation model: filtering, age grouping, and keyboard order in one pure pass. */
export function deriveInboxModel(
  chats: readonly ChatSummary[],
  filters: InboxFilters,
  searchQuery: string,
  deepMatches?: ReadonlySet<ConversationId>,
  browseIds?: ReadonlySet<ConversationId>,
  refine?: RefineContext,
  today?: { plan: TodayPlan; openFolds: ReadonlySet<TodaySectionKey> },
  talkPeople?: readonly OpenTalkPerson[],
): InboxModel {
  const now = refine?.now ?? Date.now();
  const searching = searchQuery.trim().length > 0;
  const filtered = !searching && filters.state === "today" ? [] : filterInbox(chats, filters, searchQuery, deepMatches, browseIds, refine);
  const oldestFirst = refine?.refinements.oldestFirst;
  const visibleTalkPeople = !searching && filters.state === "talk" && includeTalkPeople(filters.type, refine)
    ? (talkPeople ?? [])
    : [];
  const rows = searching ? groupBySearchMatch(filtered, searchQuery, deepMatches, talkPeople)
    : filters.state === "today" ? (today ? todayRows(today.plan, today.openFolds) : [])
    // Drafts read as one queue of prepared replies, ordered by when the draft was written, not by message age.
    : filters.state === "drafts" ? [...filtered].sort((a, b) => (oldestFirst ? -1 : 1) * ((b.draft?.updatedAt ?? 0) - (a.draft?.updatedAt ?? 0)))
      .map((chat): InboxRow => ({ kind: "chat", key: chat.conversationId, chat }))
    : filters.state === "agents" ? groupByAttention(filtered, now, oldestFirst)
    : filters.state === "talk" ? groupByTalk(filtered, now, oldestFirst, visibleTalkPeople)
    : groupByAge(filtered, now, oldestFirst);
  const kept = rows.map(keepRow);
  const navigationEntries = kept.flatMap((row, index) => (row.kind === "chat" ? [{ chat: row.chat, index }] : []));
  return { listChats: navigationEntries.map((e) => e.chat), rows: kept, navigationEntries };
}

/** How many conversations each Only show / Also include box would leave showing, if it were on. */
export function checkboxCounts(
  chats: readonly ChatSummary[],
  filters: InboxFilters,
  browseIds: ReadonlySet<ConversationId> | undefined,
  ctx: RefineContext,
): Record<OnlyKey | IncludeKey, number> {
  const count = (r: Refinements): number => filterInbox(chats, filters, "", undefined, browseIds, { ...ctx, refinements: r }).length;
  const r = ctx.refinements;
  const only = (key: OnlyKey) => count({ ...r, only: r.only.includes(key) ? r.only : [...r.only, key] });
  const include = (key: IncludeKey) => count({ ...r, include: r.include.includes(key) ? r.include : [...r.include, key] });
  return {
    attachments: only("attachments"),
    links: only("links"),
    pinned: only("pinned"),
    favorites: only("favorites"),
    settled: include("settled"),
    scheduled: include("scheduled"),
  };
}

/** A draft's body fallback when no message preview sits ahead of it: its text, else "Attachment". */
function draftBody(draft: NonNullable<ChatSummary["draft"]>): string {
  return draft.text || (draft.attachmentCount > 0 ? "Attachment" : "");
}

/** A user draft's preview line. Agent drafts keep the last-message preview and signal themselves with an icon. */
export function draftPreview(draft: NonNullable<ChatSummary["draft"]>): { label: string; body: string } | null {
  if (draft.source !== "user") return null;
  return { label: "Draft", body: draftBody(draft) };
}

export interface RowPreview {
  /** A user-typed draft replaces the preview line with a tinted "Draft" prefix. */
  readonly userDraft: { readonly label: string; readonly body: string } | null;
  /** An agent-prepared draft keeps the last message visible and signals itself with a header icon. */
  readonly agentDraft: boolean;
  /** Plain-text preview line (also spoken by screen readers). */
  readonly snippet: string;
}

/** What a conversation row shows in its preview slot and header badge for drafts vs. the last message. */
export function rowPreview(chat: Pick<ChatSummary, "displayName" | "isGroup" | "subject" | "thread" | "lastMessage" | "draft">): RowPreview {
  const agentDraft = chat.draft?.source === "agent";
  const userDraft = chat.draft?.source === "user" ? draftPreview(chat.draft) : null;
  const last = chat.lastMessage;
  const replies = chat.thread ? `Thread, ${chat.thread.replyCount} ${chat.thread.replyCount === 1 ? "reply" : "replies"} · ` : "";
  const messageSnippet = last
    ? `${replies}${last.isFromMe ? "You: " : chat.isGroup && last.senderName && last.senderName !== chat.displayName ? `${last.senderName.split(" ")[0]}: ` : ""}${
        // An email's line breaks would spend its one preview line on "Hi Sam,".
        (chat.subject ? last.text.replace(/\s+/g, " ").trim() : last.text) || (last.hasAttachments ? "Attachment" : "")
      }`
    : "";
  const snippet = userDraft
    ? `${userDraft.label}: ${userDraft.body}`
    : messageSnippet || (agentDraft && chat.draft ? draftBody(chat.draft) : "");
  return { userDraft, agentDraft, snippet };
}

type AgentSummary = NonNullable<ChatSummary["agent"]>;

/** Each attention a row can show: its Agents lens header and status word, and what the row and a toast say aloud. */
export const AGENT_ATTENTION: Record<AgentSummary["attention"], { header: string; spoken: string }> = {
  needs_you: { header: "Asking you", spoken: "agent is asking you" },
  failed: { header: "Failed", spoken: "agent failed" },
  ready: { header: "Ready", spoken: "agent finished" },
  working: { header: "Working", spoken: "agent working" },
  open: { header: "Open", spoken: "agent chat open" },
};
export const ATTENTION_ORDER = Object.keys(AGENT_ATTENTION) as AgentSummary["attention"][];

/** An Agents lens row's status line: a state word, then the question, draft, reply, thought or error. Open shows only the reply. */
export function agentStatusLine(agent: AgentSummary): { word: string | null; text: string } {
  const raw = agent.preview?.text ?? "";
  const text = raw.replace(/\s+/g, " ").trim();
  switch (agent.attention) {
    case "open":
      return { word: null, text };
    case "ready":
      return { word: agent.preview?.kind === "draft" ? "Draft ready" : "Ready", text };
    case "working":
      return { word: "Working", text: liveThoughtLine(raw) };
    default:
      return { word: AGENT_ATTENTION[agent.attention].header, text };
  }
}

/**
 * The chats that just turned needs_you, ready or failed, judged against the attentions the last list
 * showed. `before` is null for the first list, which only sets the baseline. `seen` keeps chats that
 * left the list, so one a settle took away and its Undo brought back unchanged is no arrival.
 */
export function agentArrivals(
  before: ReadonlyMap<string, AgentAttention> | null,
  summaries: readonly AgentChatSummary[],
): { arrivals: { chat: AgentChatSummary; attention: Exclude<AgentAttention, "settled"> }[]; seen: Map<string, AgentAttention> } {
  const seen = new Map(before);
  for (const chat of summaries) seen.set(chat._id, agentAttention(chat));
  if (!before) return { arrivals: [], seen };
  const arrivals = summaries.flatMap((chat) => {
    const attention = seen.get(chat._id)!;
    if (attention === "settled" || !WANTS_YOU.has(attention) || before.get(chat._id) === attention) return [];
    return [{ chat, attention }];
  });
  return { arrivals, seen };
}
