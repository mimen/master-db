import { useCallback, useRef } from "react";

/**
 * A ref for work that waits until the component goes: `fn` from the last render, run once.
 * Don't return a cleanup from a ref instead. react-native-web drops it, so it never runs on the web, and on the iPhone
 * React runs it on every render whose ref is a new function. This ref keeps its identity and acts on the null both pass last.
 */
export function useUnmountRef(fn: () => void): (node: unknown) => void {
  const latest = useRef(fn);
  latest.current = fn;
  return useCallback((node: unknown) => { if (!node) latest.current(); }, []);
}
