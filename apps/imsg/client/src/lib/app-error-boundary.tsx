import { Component, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import { Text, View } from "react-native";

type Props = { children: ReactNode };

type FallbackComponent = ComponentType<{
  readonly error: Error;
  readonly componentStack: string | null;
  readonly onReset: () => void;
}>;

type State = { error: Error | null; componentStack: string | null; Fallback: FallbackComponent | null };

/**
 * Last-resort crash net around the whole app. The crash screen UI lives in a deferred chunk
 * (`app-error-fallback.tsx`) so first-visit JS stays lean until an error actually occurs.
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: null, Fallback: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const stack = info.componentStack ?? null;
    this.setState({ componentStack: stack });
    void import("./app-error-fallback")
      .then(({ AppErrorFallback }) => {
        this.setState({ Fallback: AppErrorFallback });
      })
      .catch(() => {
        console.error("App crashed:", error, stack);
      });
  }

  private reset = (): void => {
    this.setState({ error: null, componentStack: null });
  };

  render(): ReactNode {
    const { error, componentStack, Fallback } = this.state;
    if (!error) return this.props.children;
    if (Fallback) return <Fallback error={error} componentStack={componentStack} onReset={this.reset} />;
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 32, backgroundColor: "#ffffff" }}>
        <Text style={{ fontSize: 17, fontWeight: "600" }}>Something went wrong</Text>
        <Text style={{ fontSize: 13, opacity: 0.55, textAlign: "center" }}>{error.message}</Text>
      </View>
    );
  }
}
