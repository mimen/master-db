import { VIEWS, viewShortcut } from "../inbox-model";
import { BINDINGS, formatCombo } from "./registry";
import type { CommandDefinition } from "./types";

/** Single source of truth for help titles and groups. */
export const COMMANDS: readonly CommandDefinition[] = [
  { id: "navigation.escape", title: "Back to list", group: "Navigation" },
  { id: "navigation.close", title: "Close panel / window", group: "Navigation" },
  { id: "conversation.next", title: "Next conversation", group: "Navigation" },
  { id: "conversation.previous", title: "Previous conversation", group: "Navigation" },
  { id: "conversation.activate", title: "Open / reply", group: "Navigation" },
  { id: "composer.focus", title: "Open / reply", group: "Navigation" },
  { id: "conversation.settle", title: "Settle / un-settle", group: "Conversation" },
  { id: "conversation.markUnread", title: "Mark unread", group: "Conversation" },
  { id: "conversation.later", title: "Later (snooze)", group: "Conversation" },
  { id: "conversation.skipToday", title: "Skip today (back tomorrow)", group: "Conversation" },
  { id: "conversation.followUp", title: "Follow up if no reply", group: "Conversation" },
  { id: "action.undo", title: "Undo last action", group: "Conversation" },
  { id: "conversation.new", title: "New message", group: "Conversation" },
  { id: "conversation.details", title: "Toggle details", group: "Conversation" },
  { id: "conversation.find", title: "Find in conversation", group: "Conversation" },
  { id: "agent.open", title: "Ask the agent", group: "Conversation" },
  { id: "list.focusSearch", title: "Search conversations", group: "General" },
  { id: "palette.open", title: "Search", group: "General" },
  { id: "help.open", title: "Keyboard shortcuts", group: "General" },
  { id: "settings.open", title: "Settings", group: "General" },
] as const;

export interface HelpEntry {
  title: string;
  keys: string[];
}

/** Keys a surface binds itself, outside the command registry, so help lists every key there is. */
const SURFACE_KEYS: readonly HelpEntry[] = [
  { title: "Use a suggestion", keys: ["⌥1–⌥3"] },
  { title: "Accept the suggested text", keys: ["Tab"] },
  { title: "Send an email", keys: ["⌘↵"] },
];

/** Help entries derived from the registry and the views — cannot drift from behavior.
 * Commands sharing a title (Enter opens in the list, replies elsewhere) read
 * as one entry, since to the user they are one key doing one job. Each view's
 * chord follows VIEWS order. */
export function helpEntries(): HelpEntry[] {
  const entries = new Map<string, string[]>();
  for (const command of COMMANDS) {
    const keys = BINDINGS
      .filter((b) => b.commandId === command.id)
      .map((b) => formatCombo(b.combo));
    if (keys.length === 0) continue;
    const merged = entries.get(command.title) ?? [];
    entries.set(command.title, [...merged, ...keys.filter((key) => !merged.includes(key))]);
  }
  const views = VIEWS.flatMap((view) => {
    const key = viewShortcut(view.id);
    return key ? [{ title: `Go to ${view.label}`, keys: [key] }] : [];
  });
  return [...[...entries].map(([title, keys]) => ({ title, keys })), ...views, ...SURFACE_KEYS];
}
