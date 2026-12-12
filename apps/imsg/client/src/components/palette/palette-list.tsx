import { useCallback, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useTheme } from "@/hooks/use-theme";

/**
 * Shared list behavior for every palette surface (root search, compose, and
 * whatever ⌘K grows next): one cursor model, one reveal mechanism, one row
 * shell — so the views cannot drift apart in feel.
 */

/** Minimal-scroll reveal via the platform: locks the row flush at the edge
 * being moved toward, never recenters. Palette surfaces are web-only, so the
 * DOM primitive replaces hand-measured frame math (which drifted). */
export function revealPaletteRow(key: string): void {
  if (typeof document === "undefined") return;
  document
    .querySelector(`[data-palette-key="${CSS.escape(key)}"]`)
    ?.scrollIntoView({ block: "nearest" });
}

export interface PaletteCursor {
  readonly selectedIndex: number;
  setSelectedIndex(index: number): void;
  /** Clamped cursor step; reveals the target row. */
  move(delta: -1 | 1): void;
  /** Reset to the top (query changed — a NEW list, not churn). */
  reset(): void;
  /** Latest cursor position for stable keydown closures. */
  readonly indexRef: React.RefObject<number>;
}

/**
 * Roving cursor over a keyed list. Selection resets only via `reset()` (query
 * changes); live data churn merely clamps, so background refreshes can never
 * yank the scroll. Reveal fires on cursor moves alone.
 */
export function usePaletteCursor(keys: readonly string[]): PaletteCursor {
  const [rawIndex, setRawIndex] = useState(0);
  const selectedIndex = keys.length > 0 ? Math.min(rawIndex, keys.length - 1) : 0;
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const indexRef = useRef(selectedIndex);
  indexRef.current = selectedIndex;

  const setSelectedIndex = useCallback((index: number) => {
    const clamped = keysRef.current.length > 0 ? Math.max(0, Math.min(keysRef.current.length - 1, index)) : 0;
    indexRef.current = clamped;
    setRawIndex(clamped);
  }, []);

  // STABLE functions (ref-backed): consumers may pass them into stable callbacks.
  const move = useCallback((delta: -1 | 1) => {
    const len = keysRef.current.length;
    if (len === 0) return;
    const next = Math.max(0, Math.min(len - 1, indexRef.current + delta));
    indexRef.current = next;
    setRawIndex(next);
    const key = keysRef.current[next];
    if (key) revealPaletteRow(key);
  }, []);
  const reset = useCallback(() => {
    indexRef.current = 0;
    setRawIndex(0);
    const key = keysRef.current[0];
    if (key) revealPaletteRow(key);
  }, []);

  return { selectedIndex, setSelectedIndex, move, reset, indexRef };
}

/** Row shell: hover tracking, selection highlight, and the DOM key the reveal
 * mechanism targets. Content is the caller's. */
export function PaletteListRow({
  paletteKey,
  selected,
  disabled = false,
  onPress,
  onHover,
  children,
}: {
  paletteKey: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
  onHover: () => void;
  children: React.ReactNode;
}) {
  const c = useTheme();
  return (
    <Pressable
      // RNW renders dataSet as data-* attributes; RN's types don't know it.
      {...({ dataSet: { paletteKey } } as object)}
      role="option"
      aria-selected={selected}
      aria-disabled={disabled}
      disabled={disabled}
      onPress={onPress}
      // Hover moves the palette cursor; the selection fill IS the hover
      // feedback, so no separate hover fill here.
      onHoverIn={onHover}
      style={[paletteStyles.row, selected && { backgroundColor: c.popSelected }]}
    >
      {children}
    </Pressable>
  );
}

export function PaletteSectionHeader({ title, trailing }: { title: string; trailing?: string }) {
  const c = useTheme();
  return (
    <View style={paletteStyles.sectionHeader}>
      <Text style={[paletteStyles.sectionHeaderText, { color: c.popTertiary }]}>{title}</Text>
      {trailing && <Text style={[paletteStyles.sectionHeaderText, { color: c.popTertiary }]}>{trailing}</Text>}
    </View>
  );
}

export const paletteStyles = StyleSheet.create({
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingBottom: 5,
    paddingHorizontal: 18,
    paddingTop: 10,
  },
  sectionHeaderText: {
    fontSize: 11.5,
  },
  row: {
    alignItems: "center",
    borderRadius: 10,
    flexDirection: "row",
    gap: 11,
    marginBottom: 2,
    marginHorizontal: 8,
    minHeight: 42,
    paddingHorizontal: 10,
  },
  iconBadge: {
    alignItems: "center",
    borderRadius: 7,
    height: 26,
    justifyContent: "center",
    width: 26,
  },
  textCol: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 13.5,
  },
  subtitle: {
    fontSize: 12.5,
  },
  hint: {
    fontSize: 12,
  },
  kbd: {
    borderRadius: 5,
    borderWidth: 1,
    fontSize: 11,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  empty: {
    fontSize: 13.5,
    marginVertical: 28,
    textAlign: "center",
  },
});
