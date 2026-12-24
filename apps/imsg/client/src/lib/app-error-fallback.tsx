import * as Clipboard from "expo-clipboard";
import { useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { HOVER_DIM, PRESS_DIM } from "@/constants/theme";
import { reloadApp } from "@/lib/native-update";

const LAST_CRASH_KEY = "imsg.lastCrash";
const persistedErrors = new WeakSet<Error>();

function persistCrash(error: Error, componentStack: string | null): void {
  if (persistedErrors.has(error)) return;
  persistedErrors.add(error);
  const payload = {
    message: error.message,
    stack: error.stack ?? null,
    componentStack,
    at: new Date().toISOString(),
  };
  console.error("App crashed:", payload);
  if (Platform.OS !== "web") return;
  try {
    globalThis.localStorage?.setItem(LAST_CRASH_KEY, JSON.stringify(payload));
  } catch {
    // storage full or unavailable — the on-screen stack is the fallback
  }
}

export function AppErrorFallback({
  error,
  componentStack,
  onReset,
}: {
  readonly error: Error;
  readonly componentStack: string | null;
  readonly onReset: () => void;
}): ReactNode {
  persistCrash(error, componentStack);
  const [copied, setCopied] = useState(false);
  const stack = [error.stack, componentStack].filter(Boolean).join("\n\n");

  const reload = (): void => {
    if (Platform.OS === "web" && typeof globalThis.window !== "undefined") {
      globalThis.window.location.reload();
    } else if (!reloadApp()) onReset();
  };

  const copyError = async (): Promise<void> => {
    const report = [error.message, error.stack, componentStack].filter(Boolean).join("\n\n");
    await Clipboard.setStringAsync(report);
    setCopied(true);
  };

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Something went wrong</Text>
      <Text style={styles.detail}>{error.message}</Text>
      {stack.length > 0 && (
        <ScrollView style={styles.stackWrap} contentContainerStyle={styles.stackContent}>
          <Text selectable style={styles.stack}>
            {stack}
          </Text>
        </ScrollView>
      )}
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Copy error details"
          onPress={() => { void copyError(); }}
          style={({ hovered, pressed }) => [styles.copyButton, hovered && !pressed && { opacity: HOVER_DIM }, pressed && { opacity: PRESS_DIM }]}
        >
          <Text style={styles.copyLabel}>{copied ? "Copied" : "Copy error"}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Reload app"
          onPress={reload}
          style={({ hovered, pressed }) => [styles.reloadButton, hovered && !pressed && { opacity: HOVER_DIM }, pressed && { opacity: PRESS_DIM }]}
        >
          <Text style={styles.reload}>Reload</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 32,
    backgroundColor: "#ffffff",
  },
  title: { fontSize: 17, fontWeight: "600" },
  detail: { fontSize: 13, opacity: 0.55, textAlign: "center" },
  stackWrap: {
    alignSelf: "stretch",
    maxHeight: 280,
    backgroundColor: "#f4f4f5",
    borderRadius: 8,
  },
  stackContent: { padding: 12 },
  stack: { fontSize: 11, fontFamily: Platform.select({ web: "ui-monospace, Menlo, monospace", default: "monospace" }), opacity: 0.8 },
  actions: { flexDirection: "row", gap: 8 },
  copyButton: { backgroundColor: "#f4f4f5", borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 },
  copyLabel: { color: "#27272a", fontSize: 14, fontWeight: "600" },
  reloadButton: { paddingHorizontal: 12, paddingVertical: 8 },
  reload: { fontSize: 14, fontWeight: "600", color: "#0a84ff" },
});
