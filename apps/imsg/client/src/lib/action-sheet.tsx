import { createContext, useCallback, useContext, useState } from "react";
import { ActionSheetIOS, Platform, type GestureResponderEvent } from "react-native";
import type { IconName } from "@/lib/action-presentation";
import { ActionSheetModal } from "@/components/lazy-surfaces";
import type { TrayEmoji, TrayTapback } from "@/components/tapback-tray";

export interface SheetAction {
  label: string;
  destructive?: boolean;
  /** Shown but inert, so the user learns the action exists and why it is unavailable. */
  disabled?: boolean;
  /** Desktop menu only. Left out, it is derived from the label (lib/action-presentation.ts). */
  icon?: IconName;
  /** Display-only key hint on the desktop menu. */
  shortcut?: string;
  /** Secondary line under the item, e.g. why it is disabled. */
  note?: string;
  separatorBefore?: boolean;
  onPress: () => void;
}

export interface PopoverAnchor {
  x: number;
  y: number;
  /** Align the popover's trailing edge to the invoking control. */
  align?: "start" | "end";
}

export interface SheetRequest {
  title?: string;
  actions: SheetAction[];
  /** The tapback tray, floated above the actions. */
  tapbacks?: TrayTapback[];
  /** Why the route can't react: the tray shows greyed with it. */
  tapbacksUnavailable?: string;
  /** The tray's emoji picker. */
  emoji?: TrayEmoji;
  /** Desktop right-click: viewport coords to anchor a compact popover at. */
  anchor?: PopoverAnchor;
}

type ShowSheet = (request: SheetRequest) => void;

const SheetContext = createContext<ShowSheet>(() => undefined);

export function useActionSheet(): ShowSheet {
  return useContext(SheetContext);
}

/** Viewport point of a press, for desktop popovers that should sit on the button. */
export function pressAnchor(event: GestureResponderEvent): PopoverAnchor {
  return { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
}

/**
 * Cross-platform action sheet: native ActionSheetIOS on iOS, a lazy modal on web/Android.
 */
export function ActionSheetProvider({ children }: { children: React.ReactNode }) {
  const [request, setRequest] = useState<SheetRequest | null>(null);
  const [mounted, setMounted] = useState(false);

  const show = useCallback((req: SheetRequest) => {
    if (Platform.OS === "ios" && !req.tapbacks) {
      const enabled = req.actions.filter((a) => !a.disabled);
      const labels = [...enabled.map((a) => a.label), "Cancel"];
      const destructiveIndexes = enabled
        .map((a, i) => (a.destructive ? i : -1))
        .filter((i) => i >= 0);
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title: req.title,
          options: labels,
          cancelButtonIndex: labels.length - 1,
          destructiveButtonIndex: destructiveIndexes.length === 1 ? destructiveIndexes[0] : undefined,
        },
        (index) => {
          enabled[index]?.onPress();
        },
      );
      return;
    }
    setMounted(true);
    setRequest(req);
  }, []);

  const close = useCallback(() => setRequest(null), []);

  return (
    <SheetContext.Provider value={show}>
      {children}
      {mounted && <ActionSheetModal request={request} onClose={close} />}
    </SheetContext.Provider>
  );
}
