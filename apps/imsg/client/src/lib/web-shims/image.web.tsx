import type { CSSProperties, SyntheticEvent } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

export type ImageContentFit = "cover" | "contain" | "fill" | "none" | "scale-down";
export type ImageSource = string | number | { readonly uri?: string | null } | null | undefined;

export interface ImageLoadEventData {
  readonly source: {
    readonly width: number;
    readonly height: number;
    readonly url: string;
  };
}

export interface ImageErrorEventData {
  readonly error: string;
}

export interface ImageProps {
  readonly source?: ImageSource;
  readonly style?: StyleProp<ViewStyle>;
  readonly contentFit?: ImageContentFit;
  readonly accessibilityLabel?: string;
  readonly alt?: string;
  readonly testID?: string;
  readonly transition?: number;
  readonly recyclingKey?: string | null;
  readonly cachePolicy?: string;
  readonly onLoad?: (event: ImageLoadEventData) => void;
  readonly onError?: (event: ImageErrorEventData) => void;
}

export function resolveImageUri(source: ImageSource): string | null {
  if (typeof source === "string") return source || null;
  if (source && typeof source === "object" && typeof source.uri === "string") {
    return source.uri || null;
  }
  return null;
}

export function Image({
  source,
  style,
  contentFit = "cover",
  accessibilityLabel,
  alt,
  testID,
  onLoad,
  onError,
}: ImageProps) {
  const uri = resolveImageUri(source);
  const imgStyle: CSSProperties = {
    width: "100%",
    height: "100%",
    objectFit: contentFit,
    display: "block",
  };
  const label = accessibilityLabel ?? alt ?? "";

  const handleLoad = onLoad
    ? (event: SyntheticEvent<HTMLImageElement>) => {
        const el = event.currentTarget;
        onLoad({ source: { width: el.naturalWidth, height: el.naturalHeight, url: uri ?? "" } });
      }
    : undefined;

  const handleError = onError
    ? () => {
        onError({ error: "Failed to load image" });
      }
    : undefined;

  return (
    <View style={[styles.container, style]} testID={testID}>
      {uri ? (
        <img
          src={uri}
          alt={label}
          draggable={false}
          style={imgStyle}
          onLoad={handleLoad}
          onError={handleError}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    overflow: "hidden",
  },
});
