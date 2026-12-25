import { useSyncExternalStore } from "react";
import { Dimensions, Keyboard, Platform } from "react-native";

function createKeyboardStore<T>(
  initial: T,
  attach: (set: (next: T) => void) => () => void,
): () => T {
  let value = initial;
  const listeners = new Set<() => void>();
  let detach: (() => void) | null = null;
  const set = (next: T): void => {
    if (value === next) return;
    value = next;
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    if (Platform.OS !== "web" && detach === null) detach = attach(set);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && detach !== null) {
        detach();
        detach = null;
        value = initial;
      }
    };
  };
  return () => useSyncExternalStore(subscribe, () => value, () => initial);
}

/**
 * The software keyboard's height on native, 0 on web. Pad a full-height surface's bottom by it:
 * KeyboardAvoidingView applies no padding on this RN/Fabric build, leaving inputs under the keyboard.
 * The reported height already includes the bottom safe-area strip.
 */
export const useKeyboardHeight = createKeyboardStore(0, (set) => {
  const change = Keyboard.addListener("keyboardWillChangeFrame", (e) => {
    const { height, screenY } = e.endCoordinates;
    const windowHeight = Dimensions?.get?.("window")?.height;
    if (typeof screenY === "number" && Number.isFinite(screenY) && typeof windowHeight === "number" && windowHeight > 0) {
      set(Math.max(0, Math.min(height, Math.round(windowHeight - screenY))));
      return;
    }
    set(height);
  });
  const hide = Keyboard.addListener("keyboardWillHide", () => set(0));
  return () => {
    change.remove();
    hide.remove();
  };
});

/** Whether the software keyboard is currently shown on native (always false on web). */
export const useKeyboardVisible = createKeyboardStore(false, (set) => {
  const show = Keyboard.addListener("keyboardWillShow", () => set(true));
  const hide = Keyboard.addListener("keyboardWillHide", () => set(false));
  return () => {
    show.remove();
    hide.remove();
  };
});
