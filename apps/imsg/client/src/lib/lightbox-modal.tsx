import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import Ionicons from "@expo/vector-icons/Ionicons";
import { VideoView, useVideoPlayer } from "expo-video";
import { useQuery } from "convex/react";

import { mediaApi } from "./media-api";
import type { LightboxMedia } from "./lightbox";

function LightboxVideo({ url }: { url: string }) {
  const player = useVideoPlayer(url);
  return (
    <VideoView
      player={player}
      style={styles.media}
      contentFit="contain"
      nativeControls
      onFirstFrameRender={() => player.play()}
    />
  );
}

function LightboxAttachment({ attachment }: { attachment: LightboxMedia }) {
  const media = useQuery(mediaApi.attachmentMedia, { guid: attachment.guid });
  const url = media === undefined ? attachment.originalUrl ?? null : media?.originalUrl ?? null;
  if (!url) return <Text accessibilityLabel="Media unavailable" style={{ color: "#fff" }}>Media pending or unavailable</Text>;
  return attachment.isVideo ? <LightboxVideo key={url} url={url} /> : <Image source={{ uri: url }} style={styles.media} contentFit="contain" />;
}

export function LightboxModal({
  items,
  index,
  onClose,
  onNavigate,
}: {
  readonly items: LightboxMedia[];
  readonly index: number;
  readonly onClose: () => void;
  readonly onNavigate: (delta: number) => void;
}) {
  const current = items[index];
  return (
    <Modal visible={items.length > 0} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        {current && <LightboxAttachment key={current.guid} attachment={current} />}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close viewer"
          style={({ hovered, pressed }) => [styles.close, hovered && !pressed && { backgroundColor: "rgba(255,255,255,0.14)" }, pressed && { backgroundColor: "rgba(255,255,255,0.22)" }]}
          onPress={onClose}
          hitSlop={10}
        >
          <Ionicons name="close" size={30} color="#fff" />
        </Pressable>
        {items.length > 1 && (
          <>
            {index > 0 && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Previous media"
                style={({ hovered, pressed }) => [styles.nav, { left: 8 }, hovered && !pressed && { backgroundColor: "rgba(255,255,255,0.2)" }, pressed && { backgroundColor: "rgba(255,255,255,0.28)" }]}
                onPress={() => onNavigate(-1)}
                hitSlop={10}
              >
                <Ionicons name="chevron-back" size={34} color="#fff" />
              </Pressable>
            )}
            {index < items.length - 1 && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Next media"
                style={({ hovered, pressed }) => [styles.nav, { right: 8, left: undefined }, hovered && !pressed && { backgroundColor: "rgba(255,255,255,0.2)" }, pressed && { backgroundColor: "rgba(255,255,255,0.28)" }]}
                onPress={() => onNavigate(1)}
                hitSlop={10}
              >
                <Ionicons name="chevron-forward" size={34} color="#fff" />
              </Pressable>
            )}
            <View style={styles.counter}>
              <Text style={{ color: "#fff", fontSize: 13 }}>
                {index + 1} / {items.length}
              </Text>
            </View>
          </>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.95)",
    alignItems: "center",
    justifyContent: "center",
  },
  media: {
    width: "100%",
    height: "100%",
  },
  close: {
    position: "absolute",
    top: 44,
    right: 20,
    alignItems: "center",
    borderRadius: 19,
    height: 38,
    justifyContent: "center",
    width: 38,
  },
  nav: {
    position: "absolute",
    top: "50%",
    marginTop: -20,
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  counter: {
    position: "absolute",
    bottom: 44,
    alignSelf: "center",
  },
});
