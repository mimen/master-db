import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Dimensions, StyleSheet, View, type ViewProps, type ViewStyle } from "react-native";

export interface EdgeInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Metrics {
  readonly frame: Rect;
  readonly insets: EdgeInsets;
}

export type Edge = "top" | "right" | "bottom" | "left";

const ZERO_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const ALL_EDGES: readonly Edge[] = ["top", "right", "bottom", "left"];

function readWindowFrame(): Rect {
  if (typeof window !== "undefined") {
    return { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
  }
  const win = Dimensions.get("window");
  return { x: 0, y: 0, width: win.width, height: win.height };
}

function sameInsets(a: EdgeInsets, b: EdgeInsets): boolean {
  return a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left;
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function measureProbeInsets(el: HTMLElement): EdgeInsets {
  const cs = getComputedStyle(el);
  return {
    top: Number.parseFloat(cs.paddingTop) || 0,
    right: Number.parseFloat(cs.paddingRight) || 0,
    bottom: Number.parseFloat(cs.paddingBottom) || 0,
    left: Number.parseFloat(cs.paddingLeft) || 0,
  };
}

export const SafeAreaInsetsContext = createContext<EdgeInsets | null>(ZERO_INSETS);
export const SafeAreaFrameContext = createContext<Rect | null>(null);

export const initialWindowMetrics: Metrics = {
  frame: readWindowFrame(),
  insets: ZERO_INSETS,
};

const PROBE_STYLE: CSSProperties = {
  position: "fixed",
  top: 0,
  left: 0,
  width: 0,
  height: 0,
  paddingTop: "env(safe-area-inset-top, 0px)",
  paddingRight: "env(safe-area-inset-right, 0px)",
  paddingBottom: "env(safe-area-inset-bottom, 0px)",
  paddingLeft: "env(safe-area-inset-left, 0px)",
  visibility: "hidden",
  pointerEvents: "none",
};

export function SafeAreaProvider({
  children,
  initialMetrics,
}: {
  readonly children?: ReactNode;
  readonly initialMetrics?: Metrics | null;
}) {
  const probeRef = useRef<HTMLDivElement | null>(null);
  const [insets, setInsets] = useState<EdgeInsets>(() => initialMetrics?.insets ?? ZERO_INSETS);
  const [frame, setFrame] = useState<Rect>(() => initialMetrics?.frame ?? readWindowFrame());

  useLayoutEffect(() => {
    if (typeof window === "undefined") return;
    const sync = () => {
      const probe = probeRef.current;
      if (probe) {
        const nextInsets = measureProbeInsets(probe);
        setInsets((prev) => (sameInsets(prev, nextInsets) ? prev : nextInsets));
      }
      const nextFrame = readWindowFrame();
      setFrame((prev) => (sameRect(prev, nextFrame) ? prev : nextFrame));
    };
    sync();
    window.addEventListener("resize", sync);
    window.addEventListener("orientationchange", sync);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", sync);
    return () => {
      window.removeEventListener("resize", sync);
      window.removeEventListener("orientationchange", sync);
      vv?.removeEventListener("resize", sync);
    };
  }, []);

  return (
    <SafeAreaFrameContext.Provider value={frame}>
      <SafeAreaInsetsContext.Provider value={insets}>
        <div ref={probeRef} aria-hidden="true" style={PROBE_STYLE} />
        {children}
      </SafeAreaInsetsContext.Provider>
    </SafeAreaFrameContext.Provider>
  );
}

function addInset(base: unknown, inset: number): number {
  return (typeof base === "number" ? base : 0) + inset;
}

export function SafeAreaView({
  children,
  edges = ALL_EDGES,
  style,
  ...props
}: ViewProps & { readonly edges?: readonly Edge[] }) {
  const insets = useSafeAreaInsets();
  const edgePadding: ViewStyle = {};
  const flat = style ? StyleSheet.flatten(style) : undefined;
  let hasPadding = false;
  if (edges.includes("top") && insets.top > 0) {
    edgePadding.paddingTop = addInset(flat?.paddingTop ?? flat?.paddingVertical ?? flat?.padding, insets.top);
    hasPadding = true;
  }
  if (edges.includes("right") && insets.right > 0) {
    edgePadding.paddingRight = addInset(flat?.paddingRight ?? flat?.paddingHorizontal ?? flat?.padding, insets.right);
    hasPadding = true;
  }
  if (edges.includes("bottom") && insets.bottom > 0) {
    edgePadding.paddingBottom = addInset(flat?.paddingBottom ?? flat?.paddingVertical ?? flat?.padding, insets.bottom);
    hasPadding = true;
  }
  if (edges.includes("left") && insets.left > 0) {
    edgePadding.paddingLeft = addInset(flat?.paddingLeft ?? flat?.paddingHorizontal ?? flat?.padding, insets.left);
    hasPadding = true;
  }
  return <View style={hasPadding ? [style, edgePadding] : style} {...props}>{children}</View>;
}

export function useSafeAreaInsets(): EdgeInsets {
  return useContext(SafeAreaInsetsContext) ?? ZERO_INSETS;
}

export function useSafeAreaFrame(): Rect {
  return useContext(SafeAreaFrameContext) ?? readWindowFrame();
}
