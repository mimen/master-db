import Ionicons from "@expo/vector-icons/Ionicons";
import { Fragment, useEffect, useEffectEvent, useId, useRef, useState, type JSX } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from "react-native-reanimated";

import { Springs } from "@/constants/springs";
import { Radius, Weight } from "@/constants/tokens";
import { useTheme } from "@/hooks/use-theme";
import { useTypeRamp } from "@/hooks/use-type";

import type { DropdownMenuProps, DropdownOption } from "./dropdown";
import { menuKey, placeMenu, type Rect } from "./dropdown-model";

/** The web's anchored listbox: arrows move, Enter picks, Escape closes. */
export function DropdownListbox<T extends string | number>(props: DropdownMenuProps<T>): JSX.Element {
  return (
    <Modal visible={props.anchor !== null} transparent animationType="none" onRequestClose={props.onClose}>
      <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={props.onClose} />
      {props.anchor ? <WebMenuContent {...props} anchor={props.anchor} /> : null}
    </Modal>
  );
}

function WebMenuContent<T extends string | number>({ label, anchor, options, value, active, menuWidth, align, onActive, onChoose, onClose, renderOption }: Omit<DropdownMenuProps<T>, "anchor"> & { readonly anchor: Rect }): JSX.Element {
  const theme = useTheme();
  const type = useTypeRamp();
  const viewport = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const listId = useId();
  const listRef = useRef<View>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const progress = useSharedValue(0);
  // A menu that opens under a resting pointer must not steal the keyboard highlight.
  const pointerMoved = useRef(false);
  const entered = useRef(false);

  const safeActive = options.length > 0 ? Math.min(active, options.length - 1) : 0;
  const optionId = (index: number): string => `${listId}-${index}`;

  // Window capture runs before the app's document-level shortcut dispatcher, so J, K
  // and the arrows move the menu instead of the conversation list while it is open.
  const onMenuKey = useEffectEvent((event: KeyboardEvent): void => {
    const result = menuKey(event.key, safeActive, options.length);
    event.stopPropagation();
    if (!result) return;
    event.preventDefault();
    if (result.kind === "move") {
      onActive(result.index);
      document.getElementById(optionId(result.index))?.scrollIntoView?.({ block: "nearest" });
    } else if (result.kind === "select") onChoose(result.index);
    else onClose();
  });
  useEffect(() => {
    window.addEventListener("keydown", onMenuKey, true);
    return () => window.removeEventListener("keydown", onMenuKey, true);
  }, []);

  const place = size ? placeMenu(anchor, size, viewport, align) : null;

  const animated = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ scale: 0.98 + 0.02 * progress.value }],
  }));

  const onLayout = (event: LayoutChangeEvent): void => {
    const { width, height } = event.nativeEvent.layout;
    if (!size || size.width !== width || size.height !== height) setSize({ width, height });
    if (!entered.current) {
      entered.current = true;
      progress.value = reduceMotion ? 1 : withSpring(1, Springs.snappy);
      listRef.current?.focus();
    }
  };

  const width = Math.max(anchor.width, menuWidth ?? 0);

  return (
    <Animated.View
      onLayout={onLayout}
      style={[
        styles.menu,
        { width, backgroundColor: theme.popBg, boxShadow: theme.popShadow, maxHeight: viewport.height - 16 },
        place ? { left: place.left, top: place.top } : { left: anchor.x, top: anchor.y + anchor.height + 4 },
        animated,
        { transformOrigin: `${place && place.top < anchor.y ? "bottom" : "top"} ${align === "start" ? "left" : "right"}` } as ViewStyle,
      ]}
    >
      <ScrollView bounces={false}>
        <View
          ref={listRef}
          aria-label={label}
          tabIndex={-1}
          onPointerMove={() => {
            pointerMoved.current = true;
          }}
          {...({ role: "listbox", "aria-activedescendant": options.length > 0 ? optionId(safeActive) : undefined } as object)}
          style={styles.list}
        >
          {options.map((option, index) => {
            const selected = option.value === value;
            return (
              <Fragment key={String(option.value)}>
                <SectionStart options={options} index={index} />
                <Pressable
                  id={optionId(index)}
                  role="option"
                  aria-selected={selected}
                  tabIndex={-1}
                  onHoverIn={() => {
                    if (pointerMoved.current) onActive(index);
                  }}
                  onPointerMove={() => {
                    if (index !== active) onActive(index);
                  }}
                  onPress={() => onChoose(index)}
                  style={[renderOption ? styles.customOption : styles.option, index === safeActive && { backgroundColor: theme.popSelected }]}
                >
                  {renderOption ? renderOption(option, selected) : (<>
                  <View style={styles.check}>
                    {selected && <Ionicons name="checkmark" size={15} color={theme.text} />}
                  </View>
                  <View style={styles.optionBody}>
                    <View style={styles.optionTitle}>
                      {option.icon ?? (option.dot && <View style={[styles.dot, { backgroundColor: option.dot }]} />)}
                      <Text numberOfLines={1} style={[styles.optionLabel, { color: theme.text, fontSize: type.body }]}>{option.label}</Text>
                      {option.detail && !option.description && (
                        <Text style={{ color: theme.textTertiary, fontSize: type.secondary }}>{option.detail}</Text>
                      )}
                      {option.trailing && <Text style={[styles.trailing, { color: theme.textTertiary, fontSize: type.secondary }]}>{option.trailing}</Text>}
                    </View>
                    {option.description && (
                      <Text style={[styles.description, { color: theme.textTertiary, fontSize: type.secondary }]}>{option.description}</Text>
                    )}
                  </View>
                  </>)}
                </Pressable>
              </Fragment>
            );
          })}
        </View>
      </ScrollView>
    </Animated.View>
  );
}

/** The hairline and heading that open a new section in the web menu. */
function SectionStart<T extends string | number>({ options, index }: {
  readonly options: readonly DropdownOption<T>[];
  readonly index: number;
}): JSX.Element | null {
  const theme = useTheme();
  const type = useTypeRamp();
  const section = options[index]?.section;
  if (section === undefined || (index > 0 && options[index - 1]?.section === section)) return null;
  return (
    <>
      {index > 0 && <View style={[styles.separator, { backgroundColor: theme.divider }]} />}
      {section !== "" && (
        <Text style={[styles.heading, { color: theme.textTertiary, fontSize: type.caption }]}>{section}</Text>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  dot: { width: 8, height: 8, borderRadius: Radius.full },
  menu: { position: "absolute", borderRadius: Radius.md, overflow: "hidden" },
  // The listbox holds focus for its keys; the highlighted option is the visible focus.
  list: { padding: 5, outlineWidth: 0 },
  option: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingVertical: 7,
    paddingLeft: 8,
    paddingRight: 10,
    borderRadius: Radius.sm,
    cursor: "pointer",
  } as ViewStyle,
  customOption: { borderRadius: Radius.sm, cursor: "pointer" } as ViewStyle,
  check: { width: 18, paddingTop: 1, alignItems: "center" },
  optionBody: { flex: 1 },
  optionTitle: { flexDirection: "row", alignItems: "center", gap: 6 },
  optionLabel: { flexShrink: 1 },
  trailing: { marginLeft: "auto", paddingLeft: 12 },
  separator: { height: StyleSheet.hairlineWidth, marginHorizontal: 6, marginVertical: 4 },
  heading: { fontWeight: Weight.semibold, paddingHorizontal: 8, paddingTop: 6, paddingBottom: 3 },
  description: { marginTop: 1, lineHeight: 16 },
});
