import { StyleSheet } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";

import type { SyntheticThumbState } from "./use-synthetic-scroll-metrics";

/** The synthetic scrollbar thumb overlay — geometry comes entirely from
 * useSyntheticScrollMetrics; renders nothing when there's nothing to scroll. */
export function SyntheticScrollThumb({ state }: { state: SyntheticThumbState }): React.JSX.Element | null {
  const animatedStyle = useAnimatedStyle(() => {
    const ratio = Math.min(1, Math.max(0, state.scrollY.value / state.maxScroll));
    return {
      transform: [{ translateY: ratio * state.maxTravel }],
    };
  });

  if (!state.visible) return null;
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.thumb,
        { top: state.top, height: state.height },
        animatedStyle,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  thumb: {
    position: "absolute",
    right: 2,
    width: 6,
    borderRadius: 3,
    backgroundColor: "rgba(140,140,150,0.5)",
    zIndex: 5,
  },
});
