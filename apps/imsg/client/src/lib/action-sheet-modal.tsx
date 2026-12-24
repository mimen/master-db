import { useRef } from "react";
import Ionicons from "@expo/vector-icons/Ionicons";
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLayoutMode } from "@/hooks/use-layout-mode";
import { CardShadow, Radii, Type } from "@/constants/theme";
import { presentActions } from "@/lib/action-presentation";
import { useTheme } from "@/hooks/use-theme";
import type { ThemeColors } from "@/components/ui/interaction";
import { TapbackTray } from "@/components/lazy-surfaces";
import type { PopoverAnchor, SheetAction, SheetRequest } from "./action-sheet";

function actionColor(c: ThemeColors, action: SheetAction): string {
  return action.disabled ? c.disabled : action.destructive ? c.destructive : c.text;
}

export function ActionSheetModal({
  request,
  onClose,
}: {
  readonly request: SheetRequest | null;
  readonly onClose: () => void;
}) {
  // Retain the last request through the close animation: if the branch flipped
  // to the bottom-sheet the instant request went null, its dark backdrop would
  // slide out over anchored context menus (the gray sweep-down bug).
  const lastRequestRef = useRef<SheetRequest | null>(null);
  if (request !== null) lastRequestRef.current = request;
  const rendered = request ?? lastRequestRef.current;
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH } = useWindowDimensions();
  const { wide } = useLayoutMode();
  const desktop = Platform.OS === "web" && wide;
  const variant: "popover" | "dialog" | "sheet" = rendered?.anchor
    ? "popover"
    : desktop
      ? "dialog"
      : "sheet";

  return (
    <Modal
      visible={request !== null}
      transparent
      animationType={variant === "sheet" ? "slide" : "none"}
      onRequestClose={onClose}
    >
      {variant === "popover" && rendered?.anchor ? (
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose}>
          <PopoverMenu
            request={{ ...rendered, anchor: rendered.anchor }}
            winW={winW}
            winH={winH}
            onDone={onClose}
          />
        </Pressable>
      ) : variant === "dialog" ? (
        <Pressable style={styles.dialogBackdrop} onPress={onClose}>
          {rendered?.tapbacks && (
            <TapbackTray tapbacks={rendered.tapbacks} emoji={rendered.emoji} unavailable={rendered.tapbacksUnavailable} onDone={onClose} />
          )}
          <Pressable
            {...(request !== null ? { role: "dialog", "aria-modal": true } as object : null)}
            style={[styles.dialog, { backgroundColor: theme.popBg, borderColor: theme.divider, boxShadow: theme.popShadow }]}
            onPress={() => undefined}
          >
            {rendered?.title && (
              <Text style={[styles.dialogTitle, { color: theme.textSecondary }]}>{rendered.title}</Text>
            )}
            {rendered?.actions.map((action) => (
              <Pressable
                key={action.label}
                style={({ pressed }) => [
                  styles.dialogAction,
                  pressed && { backgroundColor: theme.popSelected },
                ]}
                disabled={action.disabled}
                accessibilityState={{ disabled: !!action.disabled }}
                onPress={() => {
                  onClose();
                  action.onPress();
                }}
              >
                <Text style={[styles.dialogLabel, { color: actionColor(theme, action) }]}>
                  {action.label}
                </Text>
                {action.note && <Text style={[styles.dialogNote, { color: theme.popTertiary }]}>{action.note}</Text>}
              </Pressable>
            ))}
          </Pressable>
        </Pressable>
      ) : (
        <Pressable style={styles.backdrop} onPress={onClose}>
          <Pressable
            {...(request !== null ? { role: "dialog", "aria-modal": true } as object : null)}
            style={[styles.sheetWrap, { paddingBottom: Math.max(insets.bottom, 10) }]}
            onPress={() => undefined}
          >
            {rendered?.tapbacks && (
              <View style={styles.sheetTray}>
                <TapbackTray tapbacks={rendered.tapbacks} emoji={rendered.emoji} unavailable={rendered.tapbacksUnavailable} size="touch" onDone={onClose} />
              </View>
            )}
            <View style={[styles.sheetGroup, { backgroundColor: theme.popBg }]}>
              {rendered?.title && (
                <View style={styles.sheetTitleWrap}>
                  <Text style={[styles.title, { color: theme.textSecondary }]}>{rendered?.title}</Text>
                </View>
              )}
              {rendered?.actions.map((action, i) => (
                <View key={action.label}>
                  {(i > 0 || rendered?.title) && (
                    <View style={[styles.rowDivider, { backgroundColor: theme.divider }]} />
                  )}
                  <Pressable
                    style={({ pressed }) => [
                      styles.action,
                      pressed && { backgroundColor: theme.popSelected },
                    ]}
                    disabled={action.disabled}
                    accessibilityState={{ disabled: !!action.disabled }}
                    onPress={() => {
                      onClose();
                      action.onPress();
                    }}
                  >
                    <Text
                      style={[styles.actionLabel, { color: actionColor(theme, action) }]}
                    >
                      {action.label}
                    </Text>
                    {action.note && <Text style={[styles.actionNote, { color: theme.popTertiary }]}>{action.note}</Text>}
                  </Pressable>
                </View>
              ))}
            </View>
            <Pressable
              style={({ pressed }) => [
                styles.cancelButton,
                { backgroundColor: theme.popBg },
                pressed && { backgroundColor: theme.popSelected },
              ]}
              onPress={onClose}
            >
              <Text style={[styles.cancelLabel, { color: theme.bubbleMine }]}>Cancel</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      )}
    </Modal>
  );
}

const POP_W = 240;
const TAPBACK_GAP = 8;
const trayWidth = (buttons: number) => buttons * 36 + (buttons - 1) * 2 + 8;

/** Desktop right-click menu: a tapback pill floating above a separate menu card. */
function PopoverMenu({
  request,
  winW,
  winH,
  onDone,
}: {
  request: SheetRequest & { anchor: PopoverAnchor };
  winW: number;
  winH: number;
  onDone: () => void;
}) {
  const c = useTheme();
  const { anchor, tapbacks, actions } = request;
  const buttons = (tapbacks?.length ?? 0) + (request.emoji ? 1 : 0);
  const width = tapbacks ? Math.max(POP_W, trayWidth(buttons) + (request.tapbacksUnavailable ? 160 : 0)) : POP_W;
  const requestedLeft = anchor.align === "end" ? anchor.x - POP_W + 18 : anchor.x;
  const left = Math.max(8, Math.min(requestedLeft, winW - width - 8));
  const openUp = anchor.y > winH - 340;
  const place = openUp ? { bottom: winH - anchor.y + 6 } : { top: Math.min(anchor.y + 10, winH - 80) };
  const presented = presentActions(actions);
  const iconColumn = presented.some((p) => p.icon);
  return (
    <View style={[styles.popoverStack, { left }, place]}>
      {tapbacks && <TapbackTray tapbacks={tapbacks} emoji={request.emoji} unavailable={request.tapbacksUnavailable} onDone={onDone} />}
      {actions.length > 0 && (
        <View role="menu" style={[styles.menuCard, { backgroundColor: c.popBg, boxShadow: c.popShadow }]}>
          {actions.map((action, i) => {
            const p = presented[i]!;
            const color = actionColor(c, action);
            const iconColor = action.disabled ? c.disabled : action.destructive ? c.destructive : c.icon;
            return (
              <View key={action.label}>
                {p.separatorBefore && <View style={[styles.menuSeparator, { backgroundColor: c.divider }]} />}
                <Pressable
                  role="menuitem"
                  accessibilityLabel={p.label}
                  accessibilityHint={p.note}
                  disabled={action.disabled}
                  accessibilityState={{ disabled: !!action.disabled }}
                  onPress={() => {
                    onDone();
                    action.onPress();
                  }}
                  style={({ hovered, pressed }) => [
                    styles.menuRow,
                    !action.disabled && (hovered || pressed) && { backgroundColor: c.popSelected },
                  ]}
                >
                  {p.icon ? <Ionicons aria-hidden name={p.icon} size={15} color={iconColor} /> : iconColumn ? <View style={styles.menuIconGap} /> : null}
                  <Text numberOfLines={1} style={[styles.menuLabel, { color }]}>{p.label}</Text>
                  {p.shortcut && (
                    <Text aria-hidden style={[styles.menuShortcut, { color: action.disabled ? c.disabled : c.popTertiary }]}>
                      {p.shortcut}
                    </Text>
                  )}
                </Pressable>
                {p.note && <Text style={[styles.menuNote, { color: c.popTertiary }]}>{p.note}</Text>}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  popoverStack: {
    alignItems: "flex-start",
    gap: TAPBACK_GAP,
    position: "absolute",
  },
  menuCard: {
    borderRadius: 12,
    padding: 6,
    width: POP_W,
  },
  menuRow: {
    alignItems: "center",
    borderRadius: 8,
    flexDirection: "row",
    gap: 10,
    height: 32,
    paddingHorizontal: 9,
  },
  menuIconGap: {
    width: 15,
  },
  menuLabel: {
    flex: 1,
    fontSize: 13,
  },
  menuShortcut: {
    fontSize: 11.5,
  },
  menuNote: {
    fontSize: 11.5,
    paddingBottom: 6,
    paddingLeft: 34,
    paddingRight: 9,
    paddingTop: 2,
  },
  menuSeparator: {
    height: 1,
    marginHorizontal: 6,
    marginVertical: 4,
  },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.4)",
    justifyContent: "flex-end",
  },
  dialogBackdrop: {
    alignItems: "center",
    flex: 1,
    gap: TAPBACK_GAP,
    justifyContent: "center",
  },
  dialog: {
    borderRadius: Radii.card,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: "86%",
    paddingVertical: 6,
    ...CardShadow,
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.35,
    shadowRadius: 30,
    width: 300,
  },
  dialogTitle: {
    fontSize: Type.secondary,
    paddingHorizontal: 16,
    paddingVertical: 10,
    textAlign: "center",
  },
  sheetTray: {
    alignItems: "center",
    marginBottom: 4,
  },
  dialogAction: {
    justifyContent: "center",
    minHeight: 42,
    paddingHorizontal: 16,
  },
  dialogLabel: {
    fontSize: 15,
  },
  dialogNote: {
    fontSize: 12,
    paddingBottom: 4,
  },
  sheetWrap: {
    alignSelf: "center",
    gap: 8,
    maxWidth: 500,
    paddingHorizontal: 8,
    width: "100%",
  },
  sheetGroup: {
    borderRadius: Radii.card,
    overflow: "hidden",
  },
  sheetTitleWrap: {
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  title: {
    fontSize: Type.secondary,
    textAlign: "center",
  },
  rowDivider: {
    height: StyleSheet.hairlineWidth,
  },
  action: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 56,
    paddingHorizontal: 16,
  },
  actionLabel: {
    fontSize: 20,
    textAlign: "center",
  },
  actionNote: {
    fontSize: 13,
    paddingBottom: 6,
    textAlign: "center",
  },
  cancelButton: {
    alignItems: "center",
    borderRadius: Radii.card,
    justifyContent: "center",
    minHeight: 56,
  },
  cancelLabel: {
    fontSize: 20,
    fontWeight: "600",
  },
});
