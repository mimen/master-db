import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";

import { useTheme } from "@/hooks/use-theme";
import { focusRing, focusVisible, type InteractionState, type ThemeColors } from "./ui/interaction";
import { HEADER_FONT } from "./contacts-theme";

const DRAG = { dataSet: { tauriDragRegion: "" } } as object;
const NO_DRAG = { dataSet: { tauriDragRegion: "false" } } as object;

export type ButtonTone = "primary" | "secondary" | "ghost";

/** A 30pt text button: primary is ink, secondary is outlined, ghost is bare. */
export function ContactsButton({ label, onPress, tone = "secondary", icon, disabled, testID }: {
  readonly label: string;
  readonly onPress: () => void;
  readonly tone?: ButtonTone;
  readonly icon?: keyof typeof Ionicons.glyphMap;
  readonly disabled?: boolean;
  readonly testID?: string;
}): React.JSX.Element {
  const colors = useTheme();
  const fg = tone === "primary" ? colors.background : tone === "ghost" ? colors.textSecondary : colors.text;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={(state: InteractionState) => [
        styles.button,
        tone === "primary" && { backgroundColor: colors.text },
        tone === "secondary" && { backgroundColor: colors.surface, borderColor: colors.dividerStrong, borderWidth: 1 },
        tone !== "primary" && (state.hovered || state.pressed) && { backgroundColor: colors.rowHover },
        tone === "primary" && (state.hovered || state.pressed) && { opacity: state.pressed ? 0.8 : 0.9 },
        focusVisible(state) && focusRing(colors),
        disabled && { opacity: 0.4 },
      ]}
    >
      {icon && <Ionicons name={icon} size={14} color={fg} />}
      <Text numberOfLines={1} style={[styles.buttonLabel, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

/** A bare text action in a section header ("Add handle", "Link event", "Make primary"). */
export function TextAction({ label, onPress, accessibilityLabel }: {
  readonly label: string;
  readonly onPress: () => void;
  readonly accessibilityLabel?: string;
}): React.JSX.Element {
  const colors = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} onPress={onPress} hitSlop={6}>
      {({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => (
        <Text style={[styles.textAction, { color: hovered || pressed ? colors.text : colors.textSecondary }]}>{label}</Text>
      )}
    </Pressable>
  );
}

export function SectionHeader({ title, trailing }: { readonly title: string; readonly trailing?: ReactNode }): React.JSX.Element {
  const colors = useTheme();
  return (
    <View style={styles.sectionHeader}>
      <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.textSecondary }]}>{title}</Text>
      {typeof trailing === "string" || typeof trailing === "number"
        ? <Text style={[styles.sectionCount, { color: colors.textSecondary }]}>{trailing}</Text>
        : trailing}
    </View>
  );
}

export function Card({ children, style, testID }: { readonly children: ReactNode; readonly style?: StyleProp<ViewStyle>; readonly testID?: string }): React.JSX.Element {
  const colors = useTheme();
  return <View testID={testID} style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.divider }, style]}>{children}</View>;
}

/** A hairline between card rows. */
export function rowDivider(colors: ThemeColors, first: boolean): ViewStyle {
  return first ? {} : { borderTopWidth: StyleSheet.hairlineWidth * 2, borderTopColor: colors.divider };
}

/** The detail pane's 48pt bar: "Contacts / Title" with an optional quiet note and trailing controls. */
export function ContactsTopBar({ title, note, trailing, onCrumb }: {
  readonly title: string;
  readonly note?: string;
  readonly trailing?: ReactNode;
  readonly onCrumb?: () => void;
}): React.JSX.Element {
  const colors = useTheme();
  return (
    <View style={[styles.topBar, { borderBottomColor: colors.divider }]} {...DRAG}>
      <Pressable accessibilityRole="link" disabled={!onCrumb} onPress={onCrumb} {...NO_DRAG}>
        <Text style={[styles.crumb, { color: colors.textSecondary }]}>Contacts</Text>
      </Pressable>
      <Text style={[styles.slash, { color: colors.textTertiary }]}>/</Text>
      <Text accessibilityRole="header" numberOfLines={1} style={[styles.topTitle, { color: colors.text, fontFamily: HEADER_FONT }]}>{title}</Text>
      {note ? <Text style={[styles.topNote, { color: colors.textTertiary }]}>{note}</Text> : null}
      <View style={styles.flex} />
      <View style={styles.topTrailing} {...NO_DRAG}>{trailing}</View>
    </View>
  );
}

export function IconAction({ icon, label, onPress }: {
  readonly icon: keyof typeof Ionicons.glyphMap;
  readonly label: string;
  readonly onPress: () => void;
}): React.JSX.Element {
  const colors = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={4}
      style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [styles.iconAction, (hovered || pressed) && { backgroundColor: colors.rowHover }]}
    >
      <Ionicons name={icon} size={17} color={colors.icon} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  button: { alignItems: "center", borderRadius: 8, flexDirection: "row", gap: 6, height: 30, justifyContent: "center", paddingHorizontal: 12 },
  buttonLabel: { fontSize: 12.5, fontWeight: "600" },
  textAction: { fontSize: 12, fontWeight: "500" },
  sectionHeader: { alignItems: "baseline", flexDirection: "row", justifyContent: "space-between", marginBottom: 8, marginHorizontal: 2 },
  sectionTitle: { fontSize: 12, fontWeight: "600" },
  sectionCount: { fontSize: 12, fontVariant: ["tabular-nums"] },
  card: { borderRadius: 12, borderWidth: 1, overflow: "hidden" },
  topBar: { alignItems: "center", borderBottomWidth: 1, flexDirection: "row", gap: 6, height: 48, paddingLeft: 22, paddingRight: 12 },
  crumb: { fontSize: 13.5 },
  slash: { fontSize: 14, marginHorizontal: 4 },
  topTitle: { flexShrink: 1, fontSize: 15.5, letterSpacing: -0.15 },
  topNote: { fontSize: 12, marginLeft: 8 },
  topTrailing: { alignItems: "center", flexDirection: "row", gap: 2 },
  iconAction: { alignItems: "center", borderRadius: 7, height: 30, justifyContent: "center", width: 30 },
});
