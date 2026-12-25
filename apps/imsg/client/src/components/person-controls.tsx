import Ionicons from "@expo/vector-icons/Ionicons";
import { createElement, useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from "react-native-reanimated";

import { Springs } from "@/constants/springs";
import { useTheme } from "@/hooks/use-theme";
import { useActionSheet } from "@/lib/action-sheet";

import { focusRing, focusVisible, keyboardDriven, type InteractionState } from "./ui/interaction";

/** The contact card's own controls. They live apart from contacts-ui.tsx, which every part of Contacts loads. */

export interface DropdownOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

/**
 * The one non-lens choice control: current value plus an up-down chevron.
 * Web overlays a transparent native <select>, so the menu is the platform's
 * own with a check on the current item; iOS uses the native action sheet.
 */
export function ContactsDropdown<T extends string>({ label, value, options, onChange, style }: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly DropdownOption<T>[];
  readonly onChange: (value: T) => void;
  readonly style?: StyleProp<ViewStyle>;
}): React.JSX.Element {
  const colors = useTheme();
  const showSheet = useActionSheet();
  const [focused, setFocused] = useState(false);
  const current = options.find((o) => o.value === value)?.label ?? "";
  const face = (
    <>
      <Text numberOfLines={1} style={[styles.ddValue, { color: colors.text }]}>{current}</Text>
      <Ionicons name="chevron-expand" size={13} color={colors.icon} />
    </>
  );
  const frame = [styles.dd, { backgroundColor: colors.surface, borderColor: colors.dividerStrong }, style];
  if (Platform.OS === "web") {
    return (
      <View style={[...frame, focused && keyboardDriven() && focusRing(colors)]}>
        {face}
        {createElement("select", {
          "aria-label": label,
          value,
          onFocus: () => setFocused(true),
          onBlur: () => setFocused(false),
          onChange: (e: { target: { value: string } }) => onChange(e.target.value as T),
          style: { position: "absolute", inset: 0, opacity: 0, cursor: "pointer", width: "100%", height: "100%", font: "inherit" },
        }, options.map((o) => createElement("option", { key: o.value, value: o.value }, o.label)))}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${current}`}
      onPress={() => showSheet({
        title: label,
        actions: options.map((o) => ({ label: o.value === value ? `${o.label} ✓` : o.label, onPress: () => onChange(o.value) })),
      })}
      style={frame}
    >
      {face}
    </Pressable>
  );
}

/** The 34x20 Signal switch: ink track when on, the thumb slides on the snappy spring. */
export function ContactsSwitch({ value, onChange, label }: {
  readonly value: boolean;
  readonly onChange: (value: boolean) => void;
  readonly label: string;
}): React.JSX.Element {
  const colors = useTheme();
  const reduce = useReducedMotion();
  const x = useSharedValue(value ? 14 : 0);
  useEffect(() => {
    x.value = reduce ? (value ? 14 : 0) : withSpring(value ? 14 : 0, Springs.snappy);
  }, [value, reduce, x]);
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return (
    <Pressable
      role="switch"
      aria-checked={value}
      accessibilityLabel={label}
      onPress={() => onChange(!value)}
      hitSlop={8}
      style={(state: InteractionState) => [
        styles.switch,
        { backgroundColor: value ? colors.switchOn : colors.switchOff },
        focusVisible(state) && focusRing(colors),
      ]}
    >
      <Animated.View style={[styles.thumb, { backgroundColor: value ? colors.background : "#FFFFFF" }, thumb]} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  dd: { alignItems: "center", borderRadius: 8, borderWidth: 1, flexDirection: "row", gap: 8, height: 30, minWidth: 120, paddingLeft: 11, paddingRight: 7, position: "relative" },
  ddValue: { flex: 1, fontSize: 13 },
  switch: { borderRadius: 999, height: 20, justifyContent: "center", paddingHorizontal: 2, width: 34 },
  thumb: { borderRadius: 8, height: 16, width: 16 },
});
