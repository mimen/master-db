import { useCallback, useRef } from "react";
import type { View } from "react-native";

/**
 * A ref for work that waits until the component goes: `fn` from the last render, run once. Put it on a `View`.
 * React Native's `TextInput` detaches and attaches its refs again on every letter, so there `fn` would run as the user types; the type refuses one.
 * Don't return a cleanup from a ref instead. react-native-web drops it, so it never runs on the web, and on the iPhone
 * React runs it on every render whose ref is a new function. This ref keeps its identity and acts on the null both pass last.
 */
export function useUnmountRef(fn: () => void): (node: View | null) => void {
  const latest = useRef(fn);
  latest.current = fn;
  return useCallback((node: View | null) => { if (!node) latest.current(); }, []);
}
