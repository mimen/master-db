import { createContext, useContext, type ReactNode } from "react";
import { Dimensions, View, type ViewProps } from "react-native";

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

const ZERO_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

export const SafeAreaInsetsContext = createContext<EdgeInsets | null>(ZERO_INSETS);
export const SafeAreaFrameContext = createContext<Rect | null>(null);

export const initialWindowMetrics = {
  frame: { x: 0, y: 0, width: 0, height: 0 },
  insets: ZERO_INSETS,
};

export function SafeAreaProvider({ children }: { readonly children?: ReactNode }) {
  return <>{children}</>;
}

export function SafeAreaView({ children, ...props }: ViewProps & { readonly edges?: readonly string[] }) {
  return <View {...props}>{children}</View>;
}

export function useSafeAreaInsets(): EdgeInsets {
  return useContext(SafeAreaInsetsContext) ?? ZERO_INSETS;
}

export function useSafeAreaFrame(): Rect {
  const ctx = useContext(SafeAreaFrameContext);
  if (ctx) return ctx;
  const win = Dimensions.get("window");
  return { x: 0, y: 0, width: win.width, height: win.height };
}
