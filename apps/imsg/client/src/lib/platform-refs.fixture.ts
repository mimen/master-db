import { createRequire } from "node:module";
import { useCallback, useRef, type Ref, type RefCallback } from "react";

export type TestPlatform = "ios" | "web";

// Loaded with require: react-native-web ships no types for its own modules.
const useWebMerge = createRequire(import.meta.url)("react-native-web/dist/cjs/modules/useMergeRefs") as (...refs: unknown[]) => Ref<HTMLElement>;

/** A `View`'s ref: the iPhone hands it straight to React, the web passes it through a merge that drops a returned cleanup. */
export function useViewRef(platform: TestPlatform, ref: Ref<HTMLElement> | undefined): Ref<HTMLElement> | undefined {
  const web = useWebMerge(ref);
  return platform === "web" ? web : ref;
}

function attach(ref: Ref<HTMLElement> | undefined, node: HTMLElement): () => void {
  if (typeof ref !== "function") {
    if (ref) ref.current = node;
    return () => { if (ref) ref.current = null; };
  }
  const cleanup = ref(node);
  return typeof cleanup === "function" ? cleanup : () => { ref(null); };
}

/**
 * A `TextInput`'s ref. On the iPhone React Native 0.86 merges it with its own, rebuilt with each event count
 * (TextInput.js, useMergeRefs.js, useRefEffect.js), so every letter detaches and attaches the ref again.
 */
export function useTextInputRef(platform: TestPlatform, ref: Ref<HTMLElement> | undefined, letters: number): Ref<HTMLElement> {
  const web = useWebMerge(ref);
  const detach = useRef<(() => void) | null>(null);
  const native: RefCallback<HTMLElement> = useCallback((node) => {
    detach.current?.();
    detach.current = node ? attach(ref, node) : null;
  }, [ref, letters]);
  return platform === "web" ? web : native;
}
