import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Reanimated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { useIsFocused } from "expo-router/react-navigation";

import { Springs } from "@/constants/springs";
import { CardShadow } from "@/constants/theme";
import { Space, TypeRamp, Weight } from "@/constants/tokens";
import { useKeyboardHeight } from "@/hooks/use-keyboard-height";
import { useLayoutMode } from "@/hooks/use-layout-mode";
import { useTheme } from "@/hooks/use-theme";

export interface ToastAction {
  readonly label: string;
  readonly onPress: () => void;
  /** A keyboard shortcut that does the same thing, e.g. "⌘Z". */
  readonly hint?: string;
}

const RISE = 10;

interface Toast {
  readonly message: string;
  readonly actions: readonly ToastAction[];
}

const ToastContext = createContext<{
  readonly pill: ReactNode;
  readonly activeAnchor: symbol | undefined;
  readonly registerAnchor: (anchor: symbol) => () => void;
} | null>(null);

// A toast with a button stays long enough to reach the button.
const PLAIN_MS = 2200;
const ACTION_MS = 5000;

interface ToastState {
  readonly toast: Toast | null;
  readonly shown: boolean;
}

let toastState: ToastState = { toast: null, shown: false };
let hideTimer: ReturnType<typeof setTimeout> | null = null;
const toastListeners = new Set<() => void>();

function emitToast(next: ToastState): void {
  toastState = next;
  for (const listener of toastListeners) listener();
}

function subscribeToast(listener: () => void): () => void {
  toastListeners.add(listener);
  return () => {
    toastListeners.delete(listener);
    if (toastListeners.size === 0 && hideTimer !== null) {
      clearTimeout(hideTimer);
      hideTimer = null;
      toastState = { toast: null, shown: false };
    }
  };
}

/** Fire-and-forget feedback; safe to call from anywhere. */
export function showToast(message: string, action?: ToastAction | readonly ToastAction[]): void {
  if (toastListeners.size === 0) return;
  const next: Toast = { message, actions: action === undefined ? [] : "label" in action ? [action] : action };
  if (hideTimer !== null) clearTimeout(hideTimer);
  emitToast({ toast: next, shown: true });
  hideTimer = setTimeout(() => {
    hideTimer = null;
    emitToast({ toast: toastState.toast, shown: false });
  }, next.actions.length ? ACTION_MS : PLAIN_MS);
}

export function ToastAnchor({ children, active }: { readonly children: ReactNode; readonly active: boolean }) {
  const context = useContext(ToastContext);
  const anchor = useRef(Symbol("toast-anchor")).current;
  const focused = useIsFocused();
  const { wide } = useLayoutMode();
  const registerAnchor = context?.registerAnchor;
  useEffect(() => {
    if (active && focused) return registerAnchor?.(anchor);
  }, [active, anchor, focused, registerAnchor]);

  return (
    <View testID="thread-composer-chrome">
      {children}
      {/* Desktop: over the card's tool row. Phone: the field is the whole card, so the toast sits over the strip's
          line above it, which says the same thing while the toast shows. */}
      {context?.activeAnchor === anchor && (
        <View pointerEvents="box-none" style={[styles.overlay, wide ? { bottom: Space.md } : { top: 0 }]}>
          {context.pill}
        </View>
      )}
    </View>
  );
}

export function ToastHost({ children }: { readonly children: ReactNode }) {
  // The toast stays mounted while it fades out; `shown` drives the fade.
  const { toast, shown } = useSyncExternalStore(subscribeToast, () => toastState, () => toastState);
  const [anchors, setAnchors] = useState<ReadonlySet<symbol>>(() => new Set());
  const activeAnchor = Array.from(anchors).at(-1);
  const registerAnchor = useCallback((anchor: symbol) => {
    setAnchors((current) => new Set(current).add(anchor));
    return () => setAnchors((current) => {
      const next = new Set(current);
      next.delete(anchor);
      return next;
    });
  }, []);
  const c = useTheme();
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(0);
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();

  useEffect(() => {
    if (!toast) return;
    if (reduceMotion) {
      progress.value = shown ? 1 : 0;
      if (!shown) emitToast({ toast: null, shown: false });
      return;
    }
    progress.value = shown
      ? withSpring(1, Springs.snappy)
      : withSpring(0, Springs.smooth, (finished) => {
          if (finished) scheduleOnRN(emitToast, { toast: null, shown: false });
        });
  }, [progress, reduceMotion, shown, toast]);

  // Enter rises and fades in; leave only fades, so the toast never drops back through the composer.
  const motion = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: shown ? Math.max(0, 1 - progress.value) * RISE : 0 }],
  }));

  const actions = toast?.actions ?? [];
  // A key hint is for a keyboard: the narrow layout is a phone's.
  const { wide } = useLayoutMode();
  const pill = toast && (
    <Reanimated.View
      role="status"
      accessibilityLiveRegion="polite"
      pointerEvents={actions.length && shown ? "box-none" : "none"}
      style={[styles.toast, { backgroundColor: c.toastBg }, motion]}
    >
      <Text style={[styles.text, { color: c.toastText }]}>{toast.message}</Text>
      {actions.map((action) => (
        <Pressable
          key={action.label}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          onPress={() => {
            if (hideTimer !== null) {
              clearTimeout(hideTimer);
              hideTimer = null;
            }
            emitToast({ toast: toastState.toast, shown: false });
            action.onPress();
          }}
          style={({ hovered, pressed }) => [styles.action, (hovered || pressed) && { backgroundColor: c.toastActionHover }]}
        >
          <Text style={[styles.actionText, { color: c.toastAction }]}>{action.label}</Text>
          {wide && action.hint && <Text style={[styles.hint, { color: c.toastAction }]}>{action.hint}</Text>}
        </Pressable>
      ))}
    </Reanimated.View>
  );
  return (
    <ToastContext.Provider value={{ pill, activeAnchor, registerAnchor }}>
      {children}
      {toast && activeAnchor === undefined && (
        <View pointerEvents="box-none" style={[styles.overlay, { bottom: Space.md + Math.max(keyboardHeight, insets.bottom) }]}>
          {pill}
        </View>
      )}
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: "absolute",
    left: 0,
    right: 0,
    zIndex: 100,
    flexDirection: "row",
    justifyContent: "center",
    paddingHorizontal: Space.lg,
  },
  toast: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 12,
    minHeight: 44,
    paddingLeft: 14,
    paddingRight: 8,
    paddingVertical: 7,
    flexShrink: 1,
    maxWidth: 420,
    ...CardShadow,
    shadowOpacity: 0.18,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  text: {
    fontSize: TypeRamp.desktop.body,
    flexShrink: 1,
  },
  action: {
    alignItems: "center",
    borderRadius: 7,
    flexDirection: "row",
    gap: 6,
    height: 30,
    paddingHorizontal: 8,
  },
  actionText: {
    fontSize: TypeRamp.desktop.body,
    fontWeight: Weight.semibold,
  },
  hint: {
    fontSize: 11.5,
    fontVariant: ["tabular-nums"],
    fontWeight: "500",
    opacity: 0.6,
  },
});
