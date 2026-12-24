import { useCallback, useEffect, useRef, type CSSProperties } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

export type VideoSource = string | { readonly uri?: string | null } | null | undefined;
export type VideoContentFit = "contain" | "cover" | "fill";

function resolveVideoUri(source: VideoSource): string | undefined {
  if (typeof source === "string") return source || undefined;
  if (source && typeof source === "object" && typeof source.uri === "string") {
    return source.uri || undefined;
  }
  return undefined;
}

export class WebVideoPlayer {
  src: string | undefined;
  private _loop = false;
  private _muted = false;
  private element: HTMLVideoElement | null = null;
  private pendingPlay = false;

  constructor(source: VideoSource) {
    this.src = resolveVideoUri(source);
  }

  get loop(): boolean { return this._loop; }
  set loop(value: boolean) {
    this._loop = value;
    if (this.element) this.element.loop = value;
  }

  get muted(): boolean { return this._muted; }
  set muted(value: boolean) {
    this._muted = value;
    if (this.element) this.element.muted = value;
  }

  _attach(el: HTMLVideoElement | null): void {
    this.element = el;
    if (!el) return;
    el.loop = this._loop;
    el.muted = this._muted;
    if (this.pendingPlay) {
      this.pendingPlay = false;
      void el.play().catch(() => undefined);
    }
  }

  play(): void {
    if (!this.element) {
      this.pendingPlay = true;
      return;
    }
    void this.element.play().catch(() => undefined);
  }

  pause(): void {
    this.pendingPlay = false;
    this.element?.pause();
  }

  replace(source: VideoSource): void {
    this.src = resolveVideoUri(source);
    if (!this.element) return;
    if (this.src) {
      this.element.src = this.src;
    } else {
      this.element.removeAttribute("src");
      this.element.load();
    }
  }
}

export function useVideoPlayer(
  source: VideoSource,
  setup?: (player: WebVideoPlayer) => void,
): WebVideoPlayer {
  const uri = resolveVideoUri(source);
  const playerRef = useRef<WebVideoPlayer | null>(null);

  if (!playerRef.current) {
    playerRef.current = new WebVideoPlayer(source);
    setup?.(playerRef.current);
  }

  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    if (player.src !== uri) {
      player.replace(source);
    }
  }, [uri, source]);

  useEffect(() => () => {
    playerRef.current?.pause();
  }, []);

  return playerRef.current;
}

export interface VideoViewProps {
  readonly player: WebVideoPlayer;
  readonly style?: StyleProp<ViewStyle>;
  readonly contentFit?: VideoContentFit;
  readonly nativeControls?: boolean;
  readonly onFirstFrameRender?: () => void;
  readonly testID?: string;
}

export function VideoView({
  player,
  style,
  contentFit = "contain",
  nativeControls = true,
  onFirstFrameRender,
  testID,
}: VideoViewProps) {
  const firedSrcRef = useRef<string | undefined>(undefined);
  const attachRef = useCallback((el: HTMLVideoElement | null) => {
    player._attach(el);
  }, [player]);

  const videoStyle: CSSProperties = {
    width: "100%",
    height: "100%",
    objectFit: contentFit,
    display: "block",
  };

  const handleLoadedData = () => {
    if (firedSrcRef.current === player.src) return;
    firedSrcRef.current = player.src;
    onFirstFrameRender?.();
  };

  return (
    <View style={[styles.container, style]} testID={testID}>
      <video
        ref={attachRef}
        src={player.src}
        controls={nativeControls}
        playsInline
        preload="metadata"
        style={videoStyle}
        onLoadedData={handleLoadedData}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    overflow: "hidden",
  },
});
