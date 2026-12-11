import { useEffect } from "react";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { StyleSheet, View, type ViewStyle } from "react-native";
import { useTheme } from "@/hooks/use-theme";

// The one loop motion allows besides the send ring: each dot steps between full and 0.4 opacity, staggered.
const DOT_DELAYS_MS = [0, 200, 400] as const;
const STEP_MS = 600;
const REST_OPACITY = [1, 0.75, 0.5] as const;

interface TypingIndicatorProps {
  /** Ignored by the bubble variant, which draws the Signal theirs-bubble. */
  backgroundColor?: string;
  /** Dot color for the bare variant. */
  color?: string;
  label?: string;
  style?: ViewStyle;
  variant?: "bubble" | "bare";
}

export function TypingIndicator({
  color,
  label = "Someone is typing",
  style,
  variant = "bubble",
}: TypingIndicatorProps) {
  const reduceMotion = useReducedMotion();
  const theme = useTheme();
  const dotColor = variant === "bare" && color ? color : theme.textTertiary;

  return (
    <View
      accessibilityLabel={label}
      accessibilityLiveRegion="polite"
      aria-label={label}
      role="status"
      style={[
        styles.dots,
        variant === "bubble" && styles.bubble,
        variant === "bubble" && { backgroundColor: theme.bubbleTheirs, borderColor: theme.bubbleTheirsBorder },
        style,
      ]}
    >
      {DOT_DELAYS_MS.map((delay, index) => (
        <TypingDot
          color={dotColor}
          delay={delay}
          key={delay}
          reduceMotion={reduceMotion}
          rest={REST_OPACITY[index] ?? 1}
        />
      ))}
    </View>
  );
}

function TypingDot({
  color,
  delay,
  reduceMotion,
  rest,
}: {
  color: string;
  delay: number;
  reduceMotion: boolean;
  rest: number;
}) {
  const opacity = useSharedValue(rest);

  useEffect(() => {
    if (reduceMotion) {
      cancelAnimation(opacity);
      opacity.value = rest;
      return;
    }
    opacity.value = 1;
    const step = withTiming(0.4, { duration: STEP_MS, easing: Easing.inOut(Easing.ease) });
    opacity.value = withDelay(delay, withRepeat(step, -1, true));
    return () => cancelAnimation(opacity);
  }, [delay, opacity, reduceMotion, rest]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
  }));

  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.dot, { backgroundColor: color }, animatedStyle]}
    />
  );
}

const styles = StyleSheet.create({
  bubble: {
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 13,
    paddingVertical: 11,
  },
  dot: {
    borderRadius: 3.5,
    height: 7,
    width: 7,
  },
  dots: {
    alignItems: "center",
    alignSelf: "flex-start",
    flexDirection: "row",
    gap: 4,
  },
});
