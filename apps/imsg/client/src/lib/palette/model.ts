import { agentAttention } from "@shared/agent-attention";
import type { ChatSummary, Contact, StateFilter, TypeFilter } from "@shared/types";
import type { SearchHit } from "@/lib/api";
import type { AgentChatSummary } from "@/lib/agent-api";
import { ATTENTION_ORDER, viewOf } from "@/lib/inbox-model";
import { shortcutFor } from "@/lib/keyboard/registry";
import { WORKSPACES, type WorkspaceId } from "@/lib/workspaces";

import { inboxFilterSnapshot, type SavedView } from "./saved-views";

/**
 * Headless ⌘K palette engine — pure derivation, no React, no platform code.
 * The desktop overlay renders these sections today; a future mobile sheet
 * reuses this file untouched. Matching is deliberately substring + prefix
 * boost (the sidebar's semantics), not fuzzy: predictable beats clever.
 */

export type PaletteCommandId =
  | { kind: "state"; value: StateFilter }
  | { kind: "type"; value: TypeFilter }
  | { kind: "tab"; value: WorkspaceId }
  | { kind: "action"; value: "new-message" | "shortcuts" | "scheduled" | "settings" | "update-today" | "regenerate-today" | "later" | "follow-up" }
  | { kind: "view"; value: string };

export interface PaletteCommand {
  id: PaletteCommandId;
  title: string;
  /** Extra match terms beyond the title (e.g. "filter", "view"). */
  keywords: readonly string[];
  /** Keyboard shortcut rendered beside the title, when the command has one. */
  shortcut?: string;
}

interface LensCommand {
  title: string;
  keywords: readonly string[];
}

/** A view's palette entry takes its name from VIEWS; only the words that find it live here. */
const view = (id: StateFilter, keywords: readonly string[]): LensCommand => ({ title: viewOf(id).title ?? viewOf(id).label, keywords });

/**
 * Keyed by the filter unions, not listed by hand, so a new lens cannot ship
 * without a palette entry: a missing key is a type error here.
 *
 * The previous hand-written union lost Settled, Everyone and Known as those
 * lenses landed, and nothing caught it — a narrower union is still assignable
 * to the StateFilter/TypeFilter the handlers take, so the omission type-checks
 * cleanly. The palette is the only surface that reaches a lens by name, so
 * each miss meant a lens with no way to ask for it.
 */
const STATE_COMMANDS: Record<StateFilter, LensCommand> = {
  today: view("today", ["view", "filter", "queue", "plan", "ranked"]),
  all: view("all", ["view", "filter", "inbox", "conversations"]),
  unread: view("unread", ["view", "filter"]),
  unresponded: view("unresponded", ["view", "filter", "your turn", "needs you", "unresponded"]),
  waiting: view("waiting", ["view", "filter", "awaiting reply"]),
  drafts: view("drafts", ["view", "filter", "unsent", "prepared", "agent"]),
  talk: view("talk", ["view", "filter", "to talk to", "owe", "talk items", "people"]),
  agents: view("agents", ["view", "filter", "agent chats", "assistant"]),
  snoozed: view("snoozed", ["view", "later", "snooze", "deferred"]),
  settled: view("settled", ["view", "filter", "done", "handled", "archive"]),
};

const TYPE_COMMANDS: Record<TypeFilter, LensCommand> = {
  all: { title: "Everyone", keywords: ["view", "filter", "all senders", "including unknown"] },
  known: { title: "Known", keywords: ["view", "filter", "contacts", "saved"] },
  dm: { title: "DMs", keywords: ["view", "filter", "direct messages"] },
  group: { title: "Groups", keywords: ["view", "filter", "group chats"] },
  unknown: { title: "Unknown senders", keywords: ["view", "filter", "spam", "numbers"] },
};

function lensEntries<Value extends string>(
  kind: "state" | "type",
  table: Record<Value, LensCommand>,
): PaletteCommand[] {
  return (Object.entries(table) as [Value, LensCommand][]).map(([value, command]) => ({
    id: { kind, value } as PaletteCommandId,
    title: command.title,
    keywords: command.keywords,
  }));
}

export const PALETTE_COMMANDS: readonly PaletteCommand[] = [
  ...lensEntries("state", STATE_COMMANDS),
  ...lensEntries("type", TYPE_COMMANDS),
  ...WORKSPACES.map((workspace): PaletteCommand => ({
    id: { kind: "tab", value: workspace.id },
    title: `Go to ${workspace.label.toLowerCase()}`,
    keywords: workspace.keywords,
  })),
  { id: { kind: "action", value: "new-message" }, title: "New message", keywords: ["compose", "start", "chat"], shortcut: shortcutFor("conversation.new") },
  { id: { kind: "action", value: "later" }, title: "Later…", keywords: ["snooze", "defer", "remind me", "later"], shortcut: shortcutFor("conversation.later") },
  { id: { kind: "action", value: "follow-up" }, title: "Follow up if no reply…", keywords: ["follow up", "remind", "reminder", "no reply", "nudge"] },
  { id: { kind: "action", value: "scheduled" }, title: "Scheduled messages", keywords: ["schedule", "later", "send later", "queue", "pending"] },
  { id: { kind: "action", value: "shortcuts" }, title: "Keyboard shortcuts", keywords: ["help", "keys"], shortcut: shortcutFor("help.open") },
  { id: { kind: "action", value: "settings" }, title: "Settings", keywords: ["preferences", "options", "config"] },
  { id: { kind: "action", value: "update-today" }, title: "Update today", keywords: ["today", "queue", "refresh", "update", "rank"] },
  { id: { kind: "action", value: "regenerate-today" }, title: "Regenerate today from scratch", keywords: ["today", "queue", "rebuild", "fresh", "regenerate"] },
] as const;

export type PaletteItem =
  | { kind: "command"; key: string; command: PaletteCommand }
  | { kind: "conversation"; key: string; chat: ChatSummary }
  | { kind: "group"; key: string; chat: ChatSummary; matchedMember: string | null }
  | { kind: "message"; key: string; message: SearchHit }
  | { kind: "contact"; key: string; contact: Contact }
  | { kind: "agent"; key: string; chat: ChatSummary; agent: PaletteAgentChat };

type PaletteAgentChat = Pick<NonNullable<ChatSummary["agent"]>, "attention" | "chatId" | "title" | "activityAt">;

export interface PaletteSection {
  title: string;
  /** Commands lead the list and their icons already set them apart. */
  hideHeader?: boolean;
  items: PaletteItem[];
}

/** 3 = exact, 2 = a word starts with the needle, 1 = substring, 0 = miss. */
export function matchScore(needle: string, haystack: string): number {
  const hay = haystack.toLowerCase();
  if (hay === needle) return 3;
  const at = hay.indexOf(needle);
  if (at === -1) return 0;
  if (at === 0 || hay[at - 1] === " ") return 2;
  return 1;
}

function bestParticipantMatch(needle: string, chat: ChatSummary): { score: number; name: string | null } {
  let score = 0;
  let name: string | null = null;
  for (const p of chat.participants) {
    const label = p.name ?? p.address;
    const s = Math.max(matchScore(needle, label), matchScore(needle, p.address));
    if (s > score) {
      score = s;
      name = label;
    }
  }
  return { score, name };
}

const CAPS = { commands: 6, conversations: 5, groups: 5, messages: 8, contacts: 6, agents: 5 } as const;

/** Favorites win ties and near-ties without outranking a clearly better
 * textual match: matchScore's tiers (0/1/2/3, or 0/2/4/6 for a group name
 * hit) are always ≥1 apart, so a 0.5 bump can't cross into the next tier —
 * an exact-prefix non-favorite still beats a fuzzy favorite. Only applied
 * on top of an already-nonzero score, so a favorite with no match at all
 * never gets conjured into the results. */
const FAVORITE_BONUS = 0.5;

function commandKey(id: PaletteCommandId): string {
  return `cmd-${id.kind}-${id.value}`;
}

export interface PaletteInput {
  query: string;
  /** Recency-ordered universe — search spans everything. */
  chats: readonly ChatSummary[];
  /** Server message hits for the CURRENT query (already filtered); [] while pending. */
  messages: readonly SearchHit[];
  /** Contact-directory hits for the CURRENT query; [] while pending. */
  contacts: readonly Contact[];
  /** listAgentChats: every open agent chat. */
  agentChats?: readonly AgentChatSummary[];
  /** Saved filter views; defaults to the stored set. */
  views?: readonly SavedView[];
}

/** Each saved view is an "Open <name>" command. */
export function viewCommands(views: readonly SavedView[]): PaletteCommand[] {
  return views.map((view) => ({
    id: { kind: "view", value: view.id },
    title: `Open ${view.name}`,
    keywords: ["view", "saved", "filter"],
  }));
}

/**
 * Every open agent chat, matched on its title or the person, most urgent first. Only conversations
 * whose row shows an agent take part, so a settle still in flight has already taken its chats out.
 */
export function agentChatsSection(chats: readonly ChatSummary[], agentChats: readonly AgentChatSummary[], needle: string): PaletteSection | null {
  const rows = new Map(chats.flatMap((chat) => chat.agent && chat.conversationId ? [[chat.conversationId, chat] as const] : []));
  const items = agentChats
    .flatMap((summary) => {
      const chat = rows.get(summary.conversationId);
      const attention = agentAttention(summary);
      if (!chat || attention === "settled") return [];
      if (needle && matchScore(needle, summary.title) === 0 && matchScore(needle, chat.displayName) === 0) return [];
      const agent = { attention, chatId: summary._id, title: summary.title, activityAt: summary.updatedAt };
      return [{ kind: "agent", key: `agent-${summary._id}`, chat, agent } satisfies PaletteItem];
    })
    .sort((a, b) => ATTENTION_ORDER.indexOf(a.agent.attention) - ATTENTION_ORDER.indexOf(b.agent.attention) || b.agent.activityAt - a.agent.activityAt)
    .slice(0, CAPS.agents);
  return items.length > 0 ? { title: "Agent chats", items } : null;
}

/** Section order is the approved ranking: Commands (only when matched) →
 * DM conversations → Groups → Message hits → Contact records. Blank query
 * shows every command plus recent conversations. */
export function buildPaletteSections(input: PaletteInput): PaletteSection[] {
  const needle = input.query.trim().toLowerCase();
  const sections: PaletteSection[] = [];
  const commandList = [...PALETTE_COMMANDS, ...viewCommands(input.views ?? inboxFilterSnapshot().views)];

  if (needle.length === 0) {
    sections.push({
      title: "Commands",
      hideHeader: true,
      items: commandList.map((command) => ({
        kind: "command",
        key: commandKey(command.id),
        command,
      })),
    });
    const recents = input.chats
      .slice(0, 6)
      .map((chat): PaletteItem => ({ kind: "conversation", key: `chat-${chat.conversationId}`, chat }));
    if (recents.length > 0) sections.push({ title: "Recent", items: recents });
    return sections;
  }

  const scored = <T>(entries: Array<{ score: number; item: T }>, cap: number): T[] =>
    entries
      .filter((e) => e.score > 0)
      // Stable sort: equal scores keep the input (recency) order.
      .sort((a, b) => b.score - a.score)
      .slice(0, cap)
      .map((e) => e.item);

  const commands = scored(
    commandList.map((command) => ({
      score: Math.max(
        matchScore(needle, command.title),
        ...command.keywords.map((k) => matchScore(needle, k)),
      ),
      item: { kind: "command", key: commandKey(command.id), command } satisfies PaletteItem,
    })),
    CAPS.commands,
  );

  const conversations = scored(
    input.chats
      .filter((chat) => !chat.isGroup)
      .map((chat) => {
        const base = Math.max(matchScore(needle, chat.displayName), bestParticipantMatch(needle, chat).score, ...(chat.searchNames ?? []).map((t) => matchScore(needle, t)));
        return {
          score: base > 0 && chat.crm?.is_favorite ? base + FAVORITE_BONUS : base,
          item: { kind: "conversation", key: `chat-${chat.conversationId}`, chat } satisfies PaletteItem,
        };
      }),
    CAPS.conversations,
  );

  const groups = scored(
    input.chats
      .filter((chat) => chat.isGroup)
      .map((chat) => {
        const nameScore = matchScore(needle, chat.displayName);
        const member = bestParticipantMatch(needle, chat);
        // A group NAME hit outranks a member hit at equal match quality.
        const base = Math.max(nameScore * 2, member.score, ...(chat.searchNames ?? []).map((t) => matchScore(needle, t)));
        return {
          score: base > 0 && chat.crm?.is_favorite ? base + FAVORITE_BONUS : base,
          item: {
            kind: "group",
            key: `group-${chat.conversationId}`,
            chat,
            matchedMember: member.score > nameScore ? member.name : null,
          } satisfies PaletteItem,
        };
      }),
    CAPS.groups,
  );

  const people = [...conversations, ...groups];
  if (people.length > 0) sections.push({ title: "People", items: people });
  const agents = agentChatsSection(input.chats, input.agentChats ?? [], needle);
  if (agents) sections.push(agents);
  if (input.messages.length > 0) {
    sections.push({
      title: "Messages",
      items: input.messages.slice(0, CAPS.messages).map((message) => ({
        kind: "message",
        key: `msg-${message.guid}`,
        message,
      })),
    });
  }
  if (input.contacts.length > 0) {
    // Contacts arrive server-filtered (identity-mirror + ContactBook search
    // against the full term set, including names never sent to the client —
    // see server/identity-mirror.ts), so there's no local text-match score
    // to fold a bonus into without risking a false drop. Instead: a stable
    // favorite-first partition, preserving the server's order within each
    // group — favorites win ties the same way, without re-judging match
    // quality client-side.
    const favoriteFirst = [...input.contacts].sort(
      (a, b) => Number(b.is_favorite === true) - Number(a.is_favorite === true),
    );
    sections.push({
      title: "Contacts",
      items: favoriteFirst.slice(0, CAPS.contacts).map((contact) => ({
        kind: "contact",
        key: `contact-${contact.address}-${contact.name}`,
        contact,
      })),
    });
  }
  // Typed, commands come last under their own header, after the people and messages they'd act on.
  if (commands.length > 0) sections.push({ title: "Commands", items: commands });
  return sections;
}

/** Row-major flattening for roving keyboard selection. */
export function flattenSections(sections: readonly PaletteSection[]): PaletteItem[] {
  return sections.flatMap((s) => s.items);
}
