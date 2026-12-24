import { shellUpdateAvailable, webUpdateAvailable } from "@shared/release-identity";
import { useEffect, useState, useSyncExternalStore, type JSX, type ReactNode } from "react";
import { Linking, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";

import { useSpring } from "@/constants/springs";
import { Radii, Spacing } from "@/constants/theme";
import { useTheme } from "@/hooks/use-theme";
import { restartToStagedShell } from "@/lib/desktop-shell";
import { useNativeUpdate } from "@/lib/native-update";
import { releaseStatus } from "@/lib/release-status";
import { checkServiceWorkerUpdateForSnapshot, reloadWebClientWithServiceWorker } from "@/lib/sw-reload";

releaseStatus.subscribe(() => {
  checkServiceWorkerUpdateForSnapshot(releaseStatus.getSnapshot());
});
checkServiceWorkerUpdateForSnapshot(releaseStatus.getSnapshot());

export function ReleaseUpdateBanners(): JSX.Element | null {
  const theme = useTheme();
  const snapshot = useSyncExternalStore(
    releaseStatus.subscribe,
    releaseStatus.getSnapshot,
    releaseStatus.getSnapshot,
  );
  const [restarting, setRestarting] = useState(false);
  const [failedStagedSha, setFailedStagedSha] = useState<string | null>(null);
  const webReady = webUpdateAvailable(snapshot);
  const shellReady = shellUpdateAvailable(snapshot);
  const nativeUpdate = useNativeUpdate();
  const { installUrl } = nativeUpdate;
  // Below the status bar and the iPhone's Dynamic Island, where the chip can be tapped.
  const { top } = useSafeAreaInsets();
  const restartFailed = shellReady && failedStagedSha === snapshot.shell.stagedSha;

  if (!webReady && !shellReady && !nativeUpdate.ready && !installUrl) return null;

  const surface = {
    backgroundColor: theme.backgroundElement,
    borderColor: theme.divider,
  };

  return (
    <View
      accessibilityLiveRegion="polite"
      pointerEvents="box-none"
      style={[styles.stack, { top: top + 10 }]}
      testID="release-update-banners"
    >
      {webReady && (
        <Banner style={surface}>
          <Text style={[styles.message, { color: theme.text }]}>Web update ready</Text>
          <Text style={[styles.separator, { color: theme.textSecondary }]}>—</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reload web update"
            onPress={() => void reloadWebClientWithServiceWorker()}
            style={({ pressed }) => [styles.action, pressed && styles.pressed]}
          >
            {({ hovered, pressed }) => <Text style={[styles.actionText, { color: hovered || pressed ? theme.text : theme.accent }]}>Reload</Text>}
          </Pressable>
        </Banner>
      )}
      {nativeUpdate.ready && (
        <Banner style={surface}>
          <Text style={[styles.message, { color: theme.text }]}>App update ready</Text>
          <Text style={[styles.separator, { color: theme.textSecondary }]}>—</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reload app update"
            onPress={nativeUpdate.apply}
            style={({ pressed }) => [styles.action, pressed && styles.pressed]}
          >
            <Text style={[styles.actionText, { color: theme.accent }]}>Reload</Text>
          </Pressable>
        </Banner>
      )}
      {installUrl && (
        <Banner style={surface}>
          <Text style={[styles.message, { color: theme.text }]}>New app build</Text>
          <Text style={[styles.separator, { color: theme.textSecondary }]}>—</Text>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="Install the new app build"
            onPress={() => void Linking.openURL(installUrl)}
            style={({ pressed }) => [styles.action, pressed && styles.pressed]}
          >
            <Text style={[styles.actionText, { color: theme.accent }]}>Install</Text>
          </Pressable>
        </Banner>
      )}
      {shellReady && (
        <Banner style={surface}>
          <Text style={[styles.message, { color: restartFailed ? theme.destructive : theme.text }]}>
            {restartFailed ? "Restart failed" : "Shell update ready"}
          </Text>
          <Text style={[styles.separator, { color: theme.textSecondary }]}>—</Text>
          {restartFailed && (
            <Text style={[styles.bootstrapHint, { color: theme.textSecondary }]}>Run bun run deploy:activate</Text>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={restartFailed
              ? "Retry staged shell restart"
              : "Restart into staged shell update"}
            disabled={restarting}
            onPress={() => {
              const attemptedSha = snapshot.shell.stagedSha;
              setFailedStagedSha(null);
              setRestarting(true);
              void restartToStagedShell(undefined, attemptedSha ?? undefined).then((started) => {
                if (!started) {
                  setRestarting(false);
                  setFailedStagedSha(attemptedSha);
                }
              });
            }}
            style={({ pressed }) => [styles.action, pressed && styles.pressed]}
          >
            {({ hovered, pressed }) => <Text style={[styles.actionText, { color: hovered || pressed ? theme.text : theme.accent }]}>
              {restarting ? "Restarting…" : restartFailed ? "Retry" : "Restart"}
            </Text>}
          </Pressable>
        </Banner>
      )}
    </View>
  );
}

/** Rises 10pt and fades in on snappy, like a toast; Reduce Motion shows it in place. */
function Banner({ style, children }: { style: StyleProp<ViewStyle>; children: ReactNode }): JSX.Element {
  const snappy = useSpring("snappy");
  const shown = useSharedValue(0);
  useEffect(() => {
    shown.value = withSpring(1, snappy);
  }, [shown, snappy]);
  const rise = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ translateY: 10 * (1 - shown.value) }] }));
  return <Animated.View style={[styles.banner, style, rise]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  stack: {
    alignItems: "center",
    gap: Spacing.two,
    left: 0,
    position: "absolute",
    right: 0,
    zIndex: 1000,
  },
  banner: {
    alignItems: "center",
    borderRadius: Radii.chip,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    minHeight: 34,
    paddingHorizontal: 12,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 12,
  },
  message: { fontSize: 12, fontWeight: "600" },
  separator: { fontSize: 12, marginHorizontal: 5 },
  bootstrapHint: { fontSize: 12, marginRight: 8 },
  action: { minHeight: 30, justifyContent: "center" },
  actionText: { fontSize: 12, fontWeight: "700" },
  pressed: { opacity: 0.55 },
});
