import type { CommandId, KeyBinding } from "./types";

/**
 * Bindings per docs/keyboard-design.md: compose-first, with an Esc-entered
 * list-navigation ("glide") mode.
 *
 * Triage is a global chord, not a glide key. Opening a conversation leaves
 * glide and focuses the composer, so a list-scope letter reached the user as
 * typed text rather than as a command — the triage shortcut was unreachable in
 * the one state the user is in most of the time. Chords carry a modifier, so
 * they can be editable-safe and fire from the composer.
 */
export const BINDINGS: readonly KeyBinding[] = [
  // Global chords — safe while typing.
  { commandId: "palette.open", combo: "mod+k", scope: "global", allowInEditable: true, allowRepeat: false, preventDefault: true },
  { commandId: "conversation.find", combo: "mod+f", scope: "global", allowInEditable: true, allowRepeat: false, preventDefault: true },
  { commandId: "conversation.details", combo: "mod+i", scope: "global", allowInEditable: true, allowRepeat: false, preventDefault: true },
  { commandId: "agent.open", combo: "mod+j", scope: "global", allowInEditable: true, allowRepeat: false, preventDefault: true },
  { commandId: "navigation.escape", combo: "escape", scope: "global", allowInEditable: true, allowRepeat: false, preventDefault: false },
  { commandId: "settings.open", combo: "mod+,", scope: "global", allowInEditable: true, allowRepeat: false, preventDefault: true },
  { commandId: "help.open", combo: "mod+/", scope: "global", allowInEditable: true, allowRepeat: false, preventDefault: true },
  // Search the conversation LIST from anywhere (⌘F is find-in-conversation).
  { commandId: "list.focusSearch", combo: "mod+shift+f", scope: "global", allowInEditable: true, allowRepeat: false, preventDefault: true },
  // The browser keeps ⌘N and ⌘W for itself, so these two only ever land in the
  // desktop shell — where the Tauri native menu dispatches the same command ids
  // (desktop/src-tauri/src/lib.rs). Hidden from inline hints, which a plain
  // browser tab would show for keys that never fire there; help still lists them.
  { commandId: "conversation.new", combo: "mod+n", scope: "global", allowInEditable: true, allowRepeat: false, preventDefault: true, hidden: true },
  { commandId: "navigation.close", combo: "mod+w", scope: "global", allowInEditable: true, allowRepeat: false, preventDefault: true, hidden: true },

  // Triage. Editable-safe on purpose: the composer is where the user lives.
  { commandId: "conversation.settle", combo: "mod+e", scope: "global", allowInEditable: true, allowRepeat: false, preventDefault: true },
  { commandId: "conversation.markUnread", combo: "mod+u", scope: "global", allowInEditable: true, allowRepeat: false, preventDefault: true },
  // ⌘Z only outside text fields: the dispatcher listens on the capture phase, so
  // an editable-safe ⌘Z would take text undo away from the composer. ⌘⇧Z works anywhere.
  { commandId: "action.undo", combo: "mod+z", scope: "global", allowInEditable: false, allowRepeat: false, preventDefault: true },
  { commandId: "action.undo", combo: "mod+shift+z", scope: "global", allowInEditable: true, allowRepeat: false, preventDefault: true },

  // Navigation glides from anywhere (app load included) whenever focus is NOT
  // in a text field — j/k and the arrows are identical. While typing, arrows
  // move the caret and letters type (editable-unsafe). Pressing any of these
  // outside a field enters glide mode (runtime.moveSelection does that).
  { commandId: "conversation.next", combo: "j", scope: "global", allowInEditable: false, allowRepeat: true, preventDefault: true },
  { commandId: "conversation.next", combo: "arrowdown", scope: "global", allowInEditable: false, allowRepeat: true, preventDefault: true },
  { commandId: "conversation.previous", combo: "k", scope: "global", allowInEditable: false, allowRepeat: true, preventDefault: true },
  { commandId: "conversation.previous", combo: "arrowup", scope: "global", allowInEditable: false, allowRepeat: true, preventDefault: true },
  // Later is Superhuman's H. A plain letter, so only outside text fields, like j/k.
  { commandId: "conversation.later", combo: "h", scope: "global", allowInEditable: false, allowRepeat: false, preventDefault: true },
  { commandId: "conversation.skipToday", combo: "shift+h", scope: "global", allowInEditable: false, allowRepeat: false, preventDefault: true },
  // ⌘↓ / ⌘↑ step from anywhere, the composer included, without settling or marking read.
  { commandId: "conversation.next", combo: "mod+arrowdown", scope: "global", allowInEditable: true, allowRepeat: true, preventDefault: true },
  { commandId: "conversation.previous", combo: "mod+arrowup", scope: "global", allowInEditable: true, allowRepeat: true, preventDefault: true },
  { commandId: "conversation.activate", combo: "enter", scope: "list", allowInEditable: false, allowRepeat: false, preventDefault: true },
  // Enter OUTSIDE glide mode = jump into the open conversation's composer.
  // ORDER IS LOAD-BEARING: matchBinding returns the first match and skips
  // list-scope bindings unless glide is active, so the list-scope Enter above
  // must stay ahead of this one — in glide, Enter activates the selected row;
  // everywhere else (e.g. straight after ⌘K opens a chat) it starts a reply.
  { commandId: "composer.focus", combo: "enter", scope: "global", allowInEditable: false, allowRepeat: false, preventDefault: true },
] as const;

const KEY_SYMBOLS: Record<string, string> = {
  mod: "⌘",
  shift: "⇧",
  alt: "⌥",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  escape: "Esc",
  enter: "↵",
};

/** "mod+shift+e" → "⌘⇧E" for the help view. */
export function formatCombo(combo: string): string {
  return combo
    .split("+")
    .map((part) => KEY_SYMBOLS[part] ?? part.toUpperCase())
    .join("");
}

export function isCommandId(value: string): value is CommandId {
  return value === "conversation.followUp" || BINDINGS.some((b) => b.commandId === value);
}

/** First advertised key for a command, for inline hints. */
export function shortcutFor(id: CommandId): string | undefined {
  const binding = BINDINGS.find((b) => b.commandId === id && !b.hidden);
  return binding ? formatCombo(binding.combo) : undefined;
}
