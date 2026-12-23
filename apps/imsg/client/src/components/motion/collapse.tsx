import { useEffect, useRef, useState, type ReactNode } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";

import { useSpring } from "@/constants/springs";

export interface CollapseProps {
  /** True folds the row to height 0 and opacity 0; false grows it back (Undo). */
  readonly collapsed: boolean;
  readonly children: ReactNode;
  /** Fires once the fold finishes, so the caller can drop the row. */
  readonly onCollapsed?: () => void;
  /** The row shown. A recycled list cell that takes another row starts at rest instead of animating out of the last one's fold. */
  readonly rowKey?: string;
}

/**
 * A leaving row: height and opacity go to 0 on smooth while the rows below close the gap.
 * Stays a zero-hook passthrough until `collapsed` actually becomes true so initial list
 * renders allocate no ResizeObservers, matchMedia listeners, or Reanimated hooks per row.
 */
export function Collapse({ collapsed, children, onCollapsed, rowKey }: CollapseProps): React.JSX.Element {
  const [state, setState] = useState(() => ({ engaged: collapsed, startOpen: !collapsed, rowKey }));
  if (state.rowKey !== rowKey) {
    setState({ engaged: collapsed, startOpen: !collapsed, rowKey });
  } else if (collapsed && !state.engaged) {
    setState({ engaged: true, startOpen: true, rowKey });
  }
  if (!state.engaged) return <>{children}</>;
  return (
    <AnimatedCollapse collapsed={collapsed} startOpen={state.startOpen} onCollapsed={onCollapsed} rowKey={rowKey}>
      {children}
    </AnimatedCollapse>
  );
}

function AnimatedCollapse({
  collapsed,
  startOpen,
  children,
  onCollapsed,
  rowKey,
}: CollapseProps & { readonly startOpen: boolean }): React.JSX.Element {
  const spring = useSpring("smooth");
  const open = useSharedValue(startOpen ? 1 : 0);
  const height = useSharedValue(0);
  const [measured, setMeasured] = useState(false);
  const done = useRef(onCollapsed);
  done.current = onCollapsed;
  const shown = useRef(rowKey);

  useEffect(() => {
    if (shown.current !== rowKey) {
      shown.current = rowKey;
      open.value = collapsed ? 0 : 1;
      return;
    }
    if (collapsed && !measured) return;
    const notify = () => done.current?.();
    open.value = withSpring(collapsed ? 0 : 1, spring, (finished) => {
      "worklet";
      if (finished && collapsed) runOnJS(notify)();
    });
  }, [collapsed, measured, open, spring, rowKey]);

  const style = useAnimatedStyle(() =>
    // At rest and open the row keeps its natural height, so content changes still reflow it.
    open.value === 1 || !measured
      ? { opacity: 1 }
      : { height: height.value * open.value, opacity: open.value, overflow: "hidden" },
  );

  const onLayout = (event: LayoutChangeEvent) => {
    height.value = event.nativeEvent.layout.height;
    setMeasured(true);
  };

  return (
    <Animated.View style={style} aria-hidden={collapsed || undefined}>
      <View onLayout={onLayout}>{children}</View>
    </Animated.View>
  );
}
