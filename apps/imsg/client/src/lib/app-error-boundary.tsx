import { Component, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";

type Props = { children: ReactNode };

type FallbackComponent = ComponentType<{
  readonly error: Error;
  readonly componentStack: string | null;
  readonly onReset: () => void;
}>;

const LAST_CRASH_KEY = "imsg.lastCrash";

function persistCrash(error: Error, componentStack: string | null): void {
  const payload = { message: error.message, stack: error.stack ?? null, componentStack, at: new Date().toISOString() };
  console.error("App crashed:", payload);
  if (Platform.OS !== "web") return;
  try {
    globalThis.localStorage?.setItem(LAST_CRASH_KEY, JSON.stringify(payload));
  } catch {
    // storage full or unavailable: the on-screen message is the fallback
  }
}

type State = { error: Error | null; componentStack: string | null; Fallback: FallbackComponent | null };

/**
 * Last-resort crash net around the whole app. The full crash screen is a deferred chunk (`app-error-fallback.tsx`) so
 * first-visit JS stays lean. A crash can be the very reason chunks stop loading (a deploy, no network), so saving the
 * crash and the Reload button live here and never depend on that chunk.
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: null, Fallback: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const stack = info.componentStack ?? null;
    persistCrash(error, stack);
    this.setState({ componentStack: stack });
    void import("./app-error-fallback")
      .then(({ AppErrorFallback }) => {
        this.setState({ Fallback: AppErrorFallback });
      })
      .catch(() => undefined);
  }

  private reset = (): void => {
    this.setState({ error: null, componentStack: null });
  };

  // The iOS build carries every chunk, so its restart lives in the full screen.
  private reload = (): void => {
    if (Platform.OS === "web") globalThis.window.location.reload();
    else this.reset();
  };

  render(): ReactNode {
    const { error, componentStack, Fallback } = this.state;
    if (!error) return this.props.children;
    if (Fallback) return <Fallback error={error} componentStack={componentStack} onReset={this.reset} />;
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 32, backgroundColor: "#ffffff" }}>
        <Text style={{ fontSize: 17, fontWeight: "600" }}>Something went wrong</Text>
        <Text style={{ fontSize: 13, opacity: 0.55, textAlign: "center" }}>{error.message}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Reload app" onPress={this.reload} style={{ padding: 12 }}>
          <Text style={{ fontSize: 14, fontWeight: "600", color: "#0a84ff" }}>Reload</Text>
        </Pressable>
      </View>
    );
  }
}
