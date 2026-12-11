import { describe, expect, mock, test } from "bun:test";

if (process.env.COMMA_SAFE_AREA_WEB_CHILD !== "1") {
  test("safe-area.web measures env(safe-area-inset-*) and applies SafeAreaView edges", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir,
      env: { ...process.env, COMMA_SAFE_AREA_WEB_CHILD: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  });
} else {
  const { JSDOM } = await import("jsdom");
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");

  const renderedStyles: Record<string, unknown> = {};
  const flatten = (input: unknown): Record<string, unknown> => {
    if (!input) return {};
    if (Array.isArray(input)) return Object.assign({}, ...input.map(flatten));
    return typeof input === "object" ? { ...(input as Record<string, unknown>) } : {};
  };

  mock.module("react-native", () => ({
    Dimensions: { get: () => ({ width: 390, height: 844 }) },
    StyleSheet: { flatten },
    View: ({ children, testID, style }: { children?: unknown; testID?: string; style?: unknown }) => {
      if (testID) renderedStyles[testID] = flatten(style);
      return createElement("div", { "data-testid": testID }, children as never);
    },
  }));

  describe("safe-area.web", () => {
    test("SafeAreaProvider reads computed probe padding and SafeAreaView respects edges", async () => {
      const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost/" });
      const prevWindow = globalThis.window;
      const prevDocument = globalThis.document;
      const prevGetComputedStyle = globalThis.getComputedStyle;
      Object.assign(globalThis, {
        window: dom.window,
        document: dom.window.document,
        getComputedStyle: () => ({
          paddingTop: "47px",
          paddingRight: "0px",
          paddingBottom: "34px",
          paddingLeft: "0px",
        }),
        IS_REACT_ACT_ENVIRONMENT: true,
      });
      try {
        const { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } = await import("./safe-area.web");
        let captured = { top: -1, right: -1, bottom: -1, left: -1 };
        function Probe() {
          captured = useSafeAreaInsets();
          return createElement(
            "div",
            null,
            createElement(SafeAreaView, { testID: "top-only", edges: ["top"], style: { paddingTop: 4 } }),
            createElement(SafeAreaView, { testID: "no-edges", edges: [], style: { flex: 1 } }),
            createElement(SafeAreaView, { testID: "all-edges", style: { flex: 1 } }),
          );
        }
        const root = createRoot(dom.window.document.getElementById("root")!);
        await act(async () => {
          root.render(createElement(SafeAreaProvider, null, createElement(Probe)));
        });
        expect(captured).toEqual({ top: 47, right: 0, bottom: 34, left: 0 });
        expect(renderedStyles["top-only"]).toEqual({ paddingTop: 51 });
        expect(renderedStyles["no-edges"]).toEqual({ flex: 1 });
        expect(renderedStyles["all-edges"]).toEqual({ flex: 1, paddingTop: 47, paddingBottom: 34 });
        await act(async () => {
          root.unmount();
        });
      } finally {
        Object.assign(globalThis, {
          window: prevWindow,
          document: prevDocument,
          getComputedStyle: prevGetComputedStyle,
        });
      }
    });
  });
}
