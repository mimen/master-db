import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useEffectEvent, useRef, useState, type JSX, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { Radius } from "@/constants/tokens";
import { useTheme } from "@/hooks/use-theme";
import { useTypeRamp } from "@/hooks/use-type";
import { toolbarTitle } from "@/lib/header-font";
import { showToast } from "@/lib/toast";

import { DropdownMenu, loadDropdownMenu } from "./dropdown-menu";
import { initialIndex, type Rect } from "./dropdown-model";
import { focusRing, focusVisible, type InteractionState } from "./interaction";

export interface DropdownOption<T extends string | number> {
  readonly value: T;
  readonly label: string;
  /** Quiet text after the label, in the field and the menu ("Opus Claude"). */
  readonly detail?: string;
  /** A line under the label in the menu only. */
  readonly description?: string;
  /** A small colored dot before the label, as for a service. */
  readonly dot?: string;
  /** A mark before the label in place of a dot, such as an agent chat's state. */
  readonly icon?: ReactNode;
  /** Quiet text at the menu row's trailing edge ("Ready", "Oct 9"). */
  readonly trailing?: string;
  /**
   * Options sharing a section run together; a hairline starts each new one, under this heading
   * when it is not empty.
   */
  readonly section?: string;
}

export interface DropdownProps<T extends string | number> {
  /** Names the field and its listbox for assistive tech. */
  readonly label: string;
  readonly value: T;
  readonly options: readonly DropdownOption<T>[];
  readonly onChange: (value: T) => void;
  /** The menu is at least as wide as the field; pass this for a wider one. */
  readonly menuWidth?: number;
  /**
   * "chip" is a borderless trigger for a toolbar, such as the agent input's model picker; "title"
   * stands in for a pane header's title and opens its menu from the leading edge.
   */
  readonly variant?: "field" | "chip" | "title";
  readonly style?: StyleProp<ViewStyle>;
  /** Draws the trigger's contents in place of the variant's label and chevron, given the option chosen, if any. */
  readonly renderTrigger?: (current: DropdownOption<T> | undefined, open: boolean) => ReactNode;
  /** Draws a web menu row's contents in place of the check, label and trailing text. */
  readonly renderOption?: (option: DropdownOption<T>, selected: boolean) => ReactNode;
}

/** What the open menu needs; dropdown-menu.tsx draws it as a sheet on a phone, dropdown-menu.web.tsx as a listbox. */
export interface DropdownMenuProps<T extends string | number> {
  readonly label: string;
  readonly anchor: Rect | null;
  readonly options: readonly DropdownOption<T>[];
  readonly value: T;
  readonly active: number;
  readonly menuWidth?: number;
  readonly align: "start" | "end";
  readonly onActive: (index: number) => void;
  readonly onChoose: (index: number) => void;
  readonly onClose: () => void;
  readonly renderOption?: (option: DropdownOption<T>, selected: boolean) => ReactNode;
}

/**
 * A field showing the current value with an up-down chevron. On web it opens an
 * anchored listbox (arrows move, Enter picks, Escape closes, focus returns to the
 * field); on native it opens an action-sheet list. Every non-lens choice uses it.
 */
export function Dropdown<T extends string | number>({ label, value, options, onChange, menuWidth, variant = "field", style, renderTrigger, renderOption }: DropdownProps<T>): JSX.Element {
  const theme = useTheme();
  const type = useTypeRamp();
  const fieldRef = useRef<View>(null);
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const [active, setActive] = useState(0);
  const current = options.find((option) => option.value === value);
  const chip = variant === "chip";
  const title = variant === "title";
  const bare = chip || title;

  const open = (): void => {
    loadDropdownMenu().then(() => {
      setActive(initialIndex(options.map((option) => option.value), value));
      fieldRef.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height }));
    }, () => showToast("Couldn't open the menu. Try again."));
  };
  const close = (): void => {
    setAnchor(null);
    if (Platform.OS === "web") fieldRef.current?.focus();
  };
  const choose = (index: number): void => {
    const option = options[index];
    close();
    if (option && option.value !== value) onChange(option.value);
  };

  // Window capture runs before the app's document-level shortcut dispatcher, which
  // would otherwise take the arrows as "next conversation" and Enter as "focus the composer".
  const onTriggerKey = useEffectEvent((event: KeyboardEvent): void => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter" && event.key !== " ") return;
    if (anchor !== null || event.target !== (fieldRef.current as unknown as EventTarget | null)) return;
    event.preventDefault();
    event.stopPropagation();
    open();
  });
  useEffect(() => {
    if (Platform.OS !== "web") return;
    window.addEventListener("keydown", onTriggerKey, true);
    return () => window.removeEventListener("keydown", onTriggerKey, true);
  }, []);

  return (
    <>
      <Pressable
        ref={fieldRef}
        accessibilityRole="button"
        accessibilityLabel={current ? `${label}, ${current.label}` : label}
        aria-haspopup="listbox"
        aria-expanded={anchor !== null}
        onPress={open}
        style={(state: InteractionState) => [
          title ? styles.title : chip ? styles.chip : styles.field,
          bare ? { backgroundColor: "transparent" } : { backgroundColor: theme.surface, borderColor: theme.dividerStrong },
          (state.hovered || (bare && state.pressed)) && { backgroundColor: bare ? theme.rowHover : theme.backgroundElement },
          focusVisible(state) && focusRing(theme),
          style,
        ]}
      >
        {renderTrigger ? renderTrigger(current, anchor !== null) : (
          <>
            {current?.icon ?? (current?.dot && <View style={[styles.dot, { backgroundColor: current.dot }]} />)}
            <Text
              numberOfLines={1}
              style={title
                ? [toolbarTitle, styles.titleText, { color: theme.text }]
                : [!chip && styles.value, { color: chip ? theme.textSecondary : theme.text, fontSize: chip ? type.secondary : type.body }]}
            >
              {current?.label ?? ""}
              {current?.detail && <Text style={{ color: theme.textTertiary, fontSize: type.secondary }}>{`  ${current.detail}`}</Text>}
            </Text>
            <Ionicons name={bare ? "chevron-down" : "chevron-expand"} size={bare ? 11 : 14} color={theme.icon} />
          </>
        )}
      </Pressable>
      <DropdownMenu
        label={label}
        anchor={anchor}
        options={options}
        value={value}
        active={active}
        menuWidth={menuWidth}
        align={title ? "start" : "end"}
        renderOption={renderOption}
        onActive={setActive}
        onChoose={choose}
        onClose={close}
      />
    </>
  );
}

const styles = StyleSheet.create({
  field: {
    minHeight: 30,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 11,
    paddingRight: 7,
    borderRadius: Radius.sm,
    borderWidth: 1,
  },
  chip: { minHeight: 28, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, borderRadius: Radius.sm },
  title: { flexShrink: 1, minWidth: 0, minHeight: 28, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 6, borderRadius: Radius.sm },
  titleText: { flexShrink: 1 },
  value: { flex: 1 },
  dot: { width: 8, height: 8, borderRadius: Radius.full },
});
