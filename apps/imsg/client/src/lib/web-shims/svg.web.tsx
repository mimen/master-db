import { createElement, forwardRef, type CSSProperties, type ReactNode } from "react";

type StyleInput = CSSProperties | readonly StyleInput[] | false | null | undefined;

function flattenStyle(style: StyleInput): CSSProperties | undefined {
  if (!style) return undefined;
  if (!Array.isArray(style)) return style as CSSProperties;
  const out: Record<string, unknown> = {};
  const stack: unknown[] = [...style];
  while (stack.length > 0) {
    const item = stack.shift();
    if (!item) continue;
    if (Array.isArray(item)) {
      stack.unshift(...item);
    } else if (typeof item === "object") {
      Object.assign(out, item);
    }
  }
  return out as CSSProperties;
}

interface SvgCommonProps {
  children?: ReactNode;
  style?: StyleInput;
  color?: string;
  accessibilityLabel?: string;
  testID?: string;
  [key: string]: unknown;
}

function mapDomProps(props: SvgCommonProps): Record<string, unknown> {
  const { style, color, accessibilityLabel, testID, ...rest } = props;
  const flatStyle = flattenStyle(style);
  const mergedStyle = color
    ? { ...(flatStyle ?? {}), color }
    : flatStyle;
  const out: Record<string, unknown> = { ...rest };
  if (mergedStyle) out.style = mergedStyle;
  if (accessibilityLabel !== undefined) out["aria-label"] = accessibilityLabel;
  if (testID !== undefined) out["data-testid"] = testID;
  return out;
}

function makeSvgElement(tag: string) {
  return forwardRef<SVGElement, SvgCommonProps>(function SvgElement(props, ref) {
    const { children, ...domProps } = mapDomProps(props);
    return createElement(tag, { ...domProps, ref }, children as ReactNode);
  });
}

export const Svg = makeSvgElement("svg");
export const Path = makeSvgElement("path");
export const Circle = makeSvgElement("circle");
export const Rect = makeSvgElement("rect");
export const Line = makeSvgElement("line");
export const G = makeSvgElement("g");
export const Polygon = makeSvgElement("polygon");
export const Polyline = makeSvgElement("polyline");
export const Ellipse = makeSvgElement("ellipse");
export const Defs = makeSvgElement("defs");
export const ClipPath = makeSvgElement("clipPath");
export const LinearGradient = makeSvgElement("linearGradient");
export const RadialGradient = makeSvgElement("radialGradient");
export const Stop = makeSvgElement("stop");
export const Mask = makeSvgElement("mask");
export const Text = makeSvgElement("text");
export const TSpan = makeSvgElement("tspan");

export default Svg;
