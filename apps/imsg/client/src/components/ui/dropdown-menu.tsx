import Ionicons from "@expo/vector-icons/Ionicons";
import { Fragment, type JSX } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Radius, Weight } from "@/constants/tokens";
import { useTheme } from "@/hooks/use-theme";
import { useTypeRamp } from "@/hooks/use-type";

import type { DropdownMenuProps } from "./dropdown";

const LISTBOX = { role: "listbox" } as object;

/** The phone's list ships with the app. */
export const loadDropdownMenu = async (): Promise<unknown> => undefined;

/** The phone's action-sheet list. */
export function DropdownMenu<T extends string | number>({ label, anchor, options, value, onChoose, onClose }: DropdownMenuProps<T>): JSX.Element {
  const theme = useTheme();
  const type = useTypeRamp();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  return (
    <Modal visible={anchor !== null} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel"
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.backdrop }]}
        onPress={onClose}
      />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 8 }]}>
        <View {...LISTBOX} aria-label={label} style={[styles.sheetGroup, { backgroundColor: theme.popBg }]}>
          <Text style={[styles.sheetTitle, { color: theme.textTertiary, fontSize: type.secondary }]}>{label}</Text>
          <ScrollView style={{ maxHeight: height * 0.65 }} bounces={false}>
            {options.map((option, index) => {
              const selected = option.value === value;
              const section = option.section;
              const showHeading = section !== undefined && section !== "" && (index === 0 || options[index - 1]?.section !== section);
              return (
                <Fragment key={String(option.value)}>
                  {showHeading && (
                    <Text style={[styles.heading, { color: theme.textTertiary, fontSize: type.secondary }]}>{section}</Text>
                  )}
                  <Pressable
                    role="option"
                    aria-selected={selected}
                    onPress={() => onChoose(index)}
                    style={({ pressed }) => [
                      styles.sheetOption,
                      { borderTopColor: theme.divider },
                      pressed && { backgroundColor: theme.popSelected },
                    ]}
                  >
                    <View style={styles.optionBody}>
                      <View style={styles.optionTitle}>
                        {option.icon ?? (option.dot && <View style={[styles.dot, { backgroundColor: option.dot }]} />)}
                        <Text numberOfLines={1} style={[styles.optionLabel, { color: theme.text, fontSize: type.title }]}>
                          {option.label}
                        </Text>
                        {option.detail && !option.description && (
                          <Text style={{ color: theme.textTertiary, fontSize: type.body }}>{option.detail}</Text>
                        )}
                        {option.trailing && (
                          <Text style={[styles.trailing, { color: theme.textTertiary, fontSize: type.body }]}>{option.trailing}</Text>
                        )}
                      </View>
                      {option.description && (
                        <Text style={[styles.description, { color: theme.textTertiary, fontSize: type.secondary }]}>
                          {option.description}
                        </Text>
                      )}
                    </View>
                    {selected && <Ionicons name="checkmark" size={20} color={theme.accent} />}
                  </Pressable>
                </Fragment>
              );
            })}
          </ScrollView>
        </View>
        <Pressable
          accessibilityRole="button"
          onPress={onClose}
          style={({ pressed }) => [styles.sheetCancel, { backgroundColor: theme.popBg }, pressed && { opacity: 0.7 }]}
        >
          <Text style={{ color: theme.accent, fontSize: type.title, fontWeight: "600" }}>Cancel</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  dot: { width: 8, height: 8, borderRadius: Radius.full },
  optionBody: { flex: 1 },
  optionTitle: { flexDirection: "row", alignItems: "center", gap: 6 },
  optionLabel: { flexShrink: 1 },
  trailing: { marginLeft: "auto", paddingLeft: 12 },
  heading: { fontWeight: Weight.semibold, paddingHorizontal: 18, paddingTop: 14, paddingBottom: 6 },
  description: { marginTop: 1, lineHeight: 16 },
  sheet: { position: "absolute", left: 8, right: 8, bottom: 0, gap: 8 },
  sheetGroup: { borderRadius: Radius.lg, overflow: "hidden" },
  sheetTitle: { textAlign: "center", paddingVertical: 12 },
  sheetOption: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 56,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sheetCancel: { borderRadius: Radius.lg, minHeight: 56, alignItems: "center", justifyContent: "center" },
});
