import { DarkTheme, DefaultTheme, ThemeProvider } from "expo-router/react-navigation";
import Ionicons from "@expo/vector-icons/Ionicons";
import { loadAsync } from "expo-font";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { GestureRoot } from "@/components/gesture-root";

import { useColorScheme } from "@/hooks/use-color-scheme";

import { DesktopShellProvider } from "@/components/desktop-shell-provider";
import { AiStatusProvider } from "@/hooks/use-ai";
import { ChatDirectoryProvider } from "@/hooks/use-chats";
import { TodayProvider } from "@/hooks/use-today";
import { LaterPicker, ReleaseUpdateBanners } from "@/components/lazy-surfaces";
import { getPickRequest, subscribePickRequest } from "@/lib/later";
import { ActionSheetProvider } from "@/lib/action-sheet";
import { AppErrorBoundary } from "@/lib/app-error-boundary";
import { guardWindowFileDrops } from "@/lib/attachments";
import { installShellReleaseBridge } from "@/lib/desktop-shell";
import { hydrateDrafts } from "@/lib/drafts";
import { ClientAuthProvider } from "@/lib/convex-auth";
import { LightboxProvider } from "@/lib/lightbox";
import { pendingSends } from "@/lib/pending-sends";
import { releaseStatus } from "@/lib/release-status";
import { hydrateSettings } from "@/lib/settings";
import { hydrateSidebarWidth } from "@/lib/sidebar-width";
import { ToastHost } from "@/lib/toast";
import { ensureGlobalWebCss } from "@/lib/web-css";
import { HEADER_FONT, HEADER_FONT_SOURCE } from "@/lib/header-font";
import { BackButton } from "@/components/ui/back-button";

ensureGlobalWebCss();
// Before the first render: an icon draws an empty Text until its font is registered, and the
// header face swaps in late, so either one registered after first paint moves the sidebar header.
void loadAsync({ ...Ionicons.font, [HEADER_FONT]: HEADER_FONT_SOURCE }).catch(() => undefined);

/** Every phone modal leads with the same accent chevron, not the platform default arrow. */
const backButton = () => <BackButton />;

export default function RootLayout() {
  const colorScheme = useColorScheme();
  useEffect(() => {
    let active = true;
    const cleanups: Array<() => void> = [];
    void hydrateDrafts();
    void pendingSends.restore().catch(() => undefined);
    void hydrateSettings();
    void hydrateSidebarWidth();
    cleanups.push(installShellReleaseBridge(releaseStatus.setShell));
    if (Platform.OS === "web") cleanups.push(guardWindowFileDrops(globalThis));
    // Deferred out of entry.js: release polling and send-failure toasts are never needed before first paint.
    void import("@/lib/send-failure-toast")
      .then(({ installSendFailureToast }) => {
        if (!active) return;
        cleanups.push(installSendFailureToast());
      })
      .catch(() => undefined);
    if (typeof globalThis.document !== "undefined") {
      const doc = globalThis.document;
      void import("@/lib/deploy-reload")
        .then(({ fetchDeployedWebRelease, installWebReleaseMonitor }) => {
          if (!active) return;
          cleanups.push(
            installWebReleaseMonitor({
              document: doc,
              fetchRelease: () => fetchDeployedWebRelease((path) => fetch(path, { cache: "no-store" })),
              onRelease: releaseStatus.setDeployedWeb,
            }),
          );
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
      for (const stop of cleanups) stop();
    };
  }, []);
  // A render-phase throw anywhere below (a Convex query timing out, a deploy
    // blip) must degrade to a visible fallback, not a permanently white window.
  return (
    <AppErrorBoundary>
    <GestureRoot style={{ flex: 1 }}>
      <ClientAuthProvider>
      <ChatDirectoryProvider>
      <TodayProvider>
      <AiStatusProvider>
        <ThemeProvider value={colorScheme === "dark" ? DarkTheme : DefaultTheme}>
          <ActionSheetProvider>
            <LightboxProvider>
              <ToastHost>
                {/* freezeOnBlur: without it the conversation list keeps
                    re-rendering on every inbound event while it sits invisible
                    behind an open thread. */}
                <DesktopShellProvider>
                  <Stack screenOptions={{ freezeOnBlur: true }}>
                    <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                  {/* Chevron only. A headerBackTitle ("Messages") renders INSIDE
                      the circular glass back button on iOS 26 and gets clipped
                      to "lessag" — the native "shrink the label when it doesn't
                      fit" behaviour assumes a capsule that can grow, which the
                      circle can't. "minimal" is the supported way to ask for
                      just the chevron (React Navigation 7 replaced
                      headerBackTitleVisible with this). */}
                  <Stack.Screen
                    name="c/[conversationId]"
                    options={{ headerBackButtonDisplayMode: "minimal" }}
                  />
                  <Stack.Screen name="chat/[guid]" options={{ headerShown: false }} />
                  <Stack.Screen name="search" options={{ presentation: "modal", title: "Search", headerLeft: backButton }} />
                  <Stack.Screen name="new-chat" options={{ presentation: "modal", headerShown: false }} />
                  <Stack.Screen name="chat-info" options={{ presentation: "modal", title: "Details", headerLeft: backButton }} />
                  <Stack.Screen name="scheduled" options={{ presentation: "modal", title: "Scheduled", headerLeft: backButton }} />
                  <Stack.Screen name="agent" options={{ presentation: "modal", headerShown: false }} />
                  <Stack.Screen name="forward" options={{ presentation: "modal", headerShown: false }} />
                  <Stack.Screen name="person" options={{ presentation: "modal", title: "Contact", headerLeft: backButton }} />
                    <Stack.Screen name="settings" options={{ presentation: "modal", title: "Settings" }} />
                  </Stack>
                </DesktopShellProvider>
                <ReleaseUpdateBanners />
                <LaterPickerSlot />
                <StatusBar style="auto" />
              </ToastHost>
            </LightboxProvider>
          </ActionSheetProvider>
        </ThemeProvider>
      </AiStatusProvider>
      </TodayProvider>
      </ChatDirectoryProvider>
      </ClientAuthProvider>
    </GestureRoot>
    </AppErrorBoundary>
  );
}

/** Keeps LaterPicker (and ScheduleEditor) off the first-visit bundle until "Pick date…" is tapped. */
function LaterPickerSlot() {
  const request = useSyncExternalStore(subscribePickRequest, getPickRequest, getPickRequest);
  return request ? <LaterPicker /> : null;
}
