import { useCallback, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { openExternalUrl } from "@/lib/external-link";
import { Image } from "expo-image";
import { useAction } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { LinkPreview } from "@shared/link-preview";
import { HOVER_DIM } from "@/constants/theme";
import { useTheme } from "@/hooks/use-theme";

const fetchLinkPreviewRef = makeFunctionReference<"action", { url: string }, LinkPreview | null>("comma/linkPreview:fetchLinkPreview");

const cache = new Map<string, LinkPreview | null>();
const inFlight = new Set<string>();
const previewListeners = new Map<string, Set<() => void>>();

function notifyPreview(url: string): void {
  const listeners = previewListeners.get(url);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

function subscribePreview(
  url: string,
  fetchLinkPreview: (args: { url: string }) => Promise<LinkPreview | null>,
  listener: () => void,
): () => void {
  let listeners = previewListeners.get(url);
  if (!listeners) {
    listeners = new Set();
    previewListeners.set(url, listeners);
  }
  listeners.add(listener);
  if (!cache.has(url) && !inFlight.has(url)) {
    inFlight.add(url);
    fetchLinkPreview({ url })
      .then((data) => {
        cache.set(url, data);
      }, () => {
        cache.set(url, null);
      })
      .finally(() => {
        inFlight.delete(url);
        notifyPreview(url);
      });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) previewListeners.delete(url);
  };
}

const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/;

export function firstUrl(text: string): string | null {
  return text.match(URL_PATTERN)?.[0] ?? null;
}

export function LinkPreviewCard({ url, mine }: { url: string; mine: boolean }) {
  const theme = useTheme();
  const fetchLinkPreview = useAction(fetchLinkPreviewRef);
  const subscribe = useCallback(
    (listener: () => void) => subscribePreview(url, fetchLinkPreview, listener),
    [url, fetchLinkPreview],
  );
  const getSnapshot = useCallback(() => (cache.has(url) ? cache.get(url) : undefined), [url]);
  const preview = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  if (!preview) return null;

  const host = new URL(url).hostname.replace(/^www\./, "");

  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={preview.title ? `${preview.title}, ${host}` : host}
      onPress={() => void openExternalUrl(url)}
      style={({ hovered, pressed }) => [
        styles.card,
        mine && styles.mine,
        { backgroundColor: theme.surface, borderColor: theme.bubbleTheirsBorder },
        (hovered || pressed) && { opacity: HOVER_DIM },
      ]}
    >
      {preview.image && (
        <Image source={{ uri: preview.image }} style={styles.image} contentFit="cover" />
      )}
      <View style={styles.body}>
        {preview.title && (
          <Text numberOfLines={2} style={[styles.title, { color: theme.text }]}>
            {preview.title}
          </Text>
        )}
        <Text numberOfLines={1} style={[styles.site, { color: theme.textSecondary }]}>
          {preview.siteName ?? host}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
    width: 340,
    maxWidth: "100%",
  },
  mine: {
    alignSelf: "flex-end",
  },
  image: {
    width: "100%",
    height: 150,
  },
  body: {
    paddingHorizontal: 13,
    paddingTop: 10,
    paddingBottom: 11,
    gap: 2,
  },
  title: {
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 18,
  },
  site: {
    fontSize: 12.5,
  },
});
