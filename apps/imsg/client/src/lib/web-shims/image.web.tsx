import { useLayoutEffect, useRef, useState, type CSSProperties, type SyntheticEvent } from "react";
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

function ImageElement({
  uri,
  label,
  contentFit,
  transition,
  onLoad,
  onError,
}: {
  readonly uri: string;
  readonly label: string;
  readonly contentFit: ImageContentFit;
  readonly transition?: number;
  readonly onLoad?: (event: ImageLoadEventData) => void;
  readonly onError?: (event: ImageErrorEventData) => void;
}) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const fadeMs = typeof transition === "number" && transition > 0 ? transition : 0;
  const [loaded, setLoaded] = useState(fadeMs === 0);

  useLayoutEffect(() => {
    if (fadeMs === 0) return;
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) setLoaded(true);
  }, [fadeMs]);

  const imgStyle: CSSProperties = {
    width: "100%",
    height: "100%",
    objectFit: contentFit,
    display: "block",
    ...(fadeMs > 0
      ? { opacity: loaded ? 1 : 0, transition: `opacity ${fadeMs}ms ease` }
      : {}),
  };

  const handleLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    if (fadeMs > 0 && !loaded) setLoaded(true);
    if (onLoad) {
      const el = event.currentTarget;
      onLoad({ source: { width: el.naturalWidth, height: el.naturalHeight, url: uri } });
    }
  };

  const handleError = onError
    ? () => {
        onError({ error: "Failed to load image" });
      }
    : undefined;

  return (
    <img
      ref={imgRef}
      src={uri}
      alt={label}
      draggable={false}
      style={imgStyle}
      onLoad={handleLoad}
      onError={handleError}
    />
  );
}

export function Image({
  source,
  style,
  contentFit = "cover",
  accessibilityLabel,
  alt,
  testID,
  transition,
  recyclingKey,
  onLoad,
  onError,
}: ImageProps) {
  const uri = resolveImageUri(source);
  const label = accessibilityLabel ?? alt ?? "";

  return (
    <View style={[styles.container, style]} testID={testID}>
      {uri ? (
        <ImageElement
          key={recyclingKey ?? uri}
          uri={uri}
          label={label}
          contentFit={contentFit}
          transition={transition}
          onLoad={onLoad}
          onError={onError}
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
