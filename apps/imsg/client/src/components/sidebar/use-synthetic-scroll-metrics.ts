import { useCallback, useRef, useState } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { useSharedValue, type SharedValue } from "react-native-reanimated";

export interface SyntheticThumbState {
  readonly visible: boolean;
  /** Track starts just below the fixed chrome. */
  readonly top: number;
  readonly height: number;
  readonly scrollY: SharedValue<number>;
  readonly maxScroll: number;
  readonly maxTravel: number;
}

export interface SyntheticScrollMetrics {
  readonly thumb: SyntheticThumbState;
  /** Latest viewport height (ref-backed; safe inside stable closures). */
  viewportHeight(): number;
  onViewportHeight(height: number): void;
  /** For plain FlatLists whose onContentSizeChange IS reliable (FlashList's
   * isn't — its dimensions arrive via scroll events instead). */
  onContentHeight(height: number): void;
  onScroll(event: NativeSyntheticEvent<NativeScrollEvent>): void;
}

/**
 * Passive synthetic-scrollbar geometry, shared by both sidebars. The native
 * indicator is hidden so it doesn't run behind the glass top bar; this thumb
 * starts just below the bar while content still scrolls under it. Driven by
 * a Reanimated SharedValue so scrolling doesn't re-render. Purely observational —
 * this hook NEVER scrolls anything.
 */
export function useSyntheticScrollMetrics(args: {
  readonly chromeHeight: number;
  readonly footerHeight?: number;
  readonly estimatedContentHeight: number;
}): SyntheticScrollMetrics {
  const { chromeHeight, footerHeight = 0, estimatedContentHeight } = args;
  const [contentH, setContentH] = useState(0);
  const [viewportH, setViewportH] = useState(0);
  const contentHRef = useRef(0);
  const viewportHRef = useRef(0);
  const scrollY = useSharedValue(0);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const ne = event.nativeEvent;
    scrollY.value = ne.contentOffset.y;
    if (Math.abs(ne.contentSize.height - contentHRef.current) > 1) {
      contentHRef.current = ne.contentSize.height;
      setContentH(ne.contentSize.height);
    }
    if (Math.abs(ne.layoutMeasurement.height - viewportHRef.current) > 1) {
      viewportHRef.current = ne.layoutMeasurement.height;
      setViewportH(ne.layoutMeasurement.height);
    }
  }, [scrollY]);

  const effContentH = contentH > 0 ? contentH : estimatedContentHeight;
  const trackH = Math.max(0, viewportH - chromeHeight - footerHeight - 6);
  const visible = viewportH > 0 && effContentH > viewportH + 4;
  const height = visible ? Math.max(36, (trackH * viewportH) / effContentH) : 0;
  const maxScroll = Math.max(1, effContentH - viewportH);
  const maxTravel = Math.max(0, trackH - height);

  return {
    thumb: { visible, top: chromeHeight, height, scrollY, maxScroll, maxTravel },
    viewportHeight: () => viewportHRef.current,
    onViewportHeight(h) {
      if (Math.abs(h - viewportHRef.current) <= 1) return;
      viewportHRef.current = h;
      setViewportH(h);
    },
    onContentHeight(h) {
      if (Math.abs(h - contentHRef.current) <= 1) return;
      contentHRef.current = h;
      setContentH(h);
    },
    onScroll,
  };
}
