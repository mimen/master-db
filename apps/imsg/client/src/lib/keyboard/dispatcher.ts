import { Platform } from "react-native";
import { traceTriage } from "../triage-trace";
import { matchBinding, runCommand } from "./controller";

/**
 * THE one application keydown listener (capture phase — react-native-web's
 * TextInput stops keydown bubbling while focused, so bubble-phase listeners
 * never see shortcuts typed in the composer). No-ops on native: browser
 * globals are only touched inside install(), never at module scope.
 */

function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable ||
    target.closest("[contenteditable='true']") !== null
  );
}

const INTERACTIVE_ROLE = /^(button|menuitem|link|tab|option|checkbox|switch)$/;

function isInteractiveTarget(target: EventTarget | null): boolean {
  for (let el = typeof HTMLElement !== "undefined" && target instanceof HTMLElement ? target : null; el; el = el.parentElement) {
    if (el.tagName === "BUTTON" || (el.tagName === "A" && el.hasAttribute("href")) || INTERACTIVE_ROLE.test(el.getAttribute("role") ?? "")) return true;
  }
  return false;
}

function hasOpenModal(): boolean {
  const els = document.querySelectorAll('[role="dialog"],[role="menu"]');
  for (let i = 0; i < els.length; i++) {
    const el = els[i]!;
    if (el.getClientRects().length === 0) continue;
    // A narrow window draws the side pane as an overlay, which react-native-web marks as a dialog. It is still the pane:
    // ⌘I closes it, and the list behind it answers.
    if (el.querySelector('[data-utility-presentation="overlay"]')) continue;
    const inner = el.querySelector("[tabindex],[role]");
    if (inner && getComputedStyle(inner).pointerEvents === "none") continue;
    return true;
  }
  return false;
}

export function installKeyboardDispatcher(): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined") return () => undefined;

  const onKeyDown = (event: KeyboardEvent) => {
    // IME composition, dead keys, and AltGraph chords are text input, not shortcuts.
    if (event.isComposing || event.keyCode === 229 || event.key === "Process" || event.key === "Dead") return;
    if (event.getModifierState?.("AltGraph")) return;

    const binding = matchBinding(event);
    if ((event.metaKey || event.ctrlKey) && !["Meta", "Control", "Shift", "Alt"].includes(event.key)) {
      const mods = `${event.metaKey ? "cmd+" : ""}${event.ctrlKey ? "ctrl+" : ""}${event.altKey ? "alt+" : ""}${event.shiftKey ? "shift+" : ""}`;
      traceTriage({ kind: "key", combo: mods + event.key, code: event.code, command: binding?.commandId ?? null });
    }
    if (!binding) return;
    if (event.repeat && !binding.allowRepeat) return;
    // Fail closed: a binding not marked editable-safe never fires from a text field,
    // even if scope bookkeeping is stale.
    if (isEditableTarget(event.target) && !binding.allowInEditable) return;
    const cmd = binding.commandId;
    if (cmd !== "navigation.escape" && cmd !== "navigation.close" && cmd !== "palette.open" && hasOpenModal()) return;
    if ((cmd === "composer.focus" || cmd === "conversation.activate") && isInteractiveTarget(event.target)) return;

    // Stepping through the list takes the keyboard there, so the next Enter opens the row, not the tab or button last clicked.
    if ((cmd === "conversation.next" || cmd === "conversation.previous") && isInteractiveTarget(event.target)) (event.target as HTMLElement).blur();

    if (binding.preventDefault) event.preventDefault();
    runCommand(cmd, "keyboard");
  };

  document.addEventListener("keydown", onKeyDown, true);
  return () => document.removeEventListener("keydown", onKeyDown, true);
}
