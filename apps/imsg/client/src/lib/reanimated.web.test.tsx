import { describe, expect, mock, test } from "bun:test";

if (process.env.COMMA_REANIMATED_WEB_CHILD !== "1") {
  test("reanimated.web shared values, springs/timings, runOnJS, and scheduleOnRN work deterministically", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir,
      env: { ...process.env, COMMA_REANIMATED_WEB_CHILD: "1" },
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
  const { act, createElement, forwardRef } = await import("react");
  const { createRoot } = await import("react-dom/client");

  mock.module("react-native", () => ({
    View: forwardRef<HTMLDivElement, Record<string, unknown>>(function MockView({ children, testID, style: _style, ...rest }, ref) {
      return createElement("div", { ref, "data-testid": testID, ...rest }, children as never);
    }),
  }));

  describe("reanimated.web", () => {
    test("shared values, instant springs/timings, runOnJS, and scheduleOnRN work deterministically", async () => {
      const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost/" });
      const prevWindow = globalThis.window;
      const prevDocument = globalThis.document;
      const prevHTMLElement = globalThis.HTMLElement;
      Object.assign(globalThis, {
        window: dom.window,
        document: dom.window.document,
        HTMLElement: dom.window.HTMLElement,
        IS_REACT_ACT_ENVIRONMENT: true,
      });
      try {
        const {
          default: Animated,
          cancelAnimation,
          Easing,
          FadeIn,
          FadeInUp,
          ReduceMotion,
          runOnJS,
          useAnimatedReaction,
          useAnimatedStyle,
          useSharedValue,
          withRepeat,
          withSpring,
          withTiming,
        } = await import("./reanimated.web");
        const { scheduleOnRN } = await import("./worklets.web");

        let svRef!: ReturnType<typeof useSharedValue<number>>;
        const reactions: Array<[boolean, boolean | null]> = [];
        function Harness() {
          const sv = useSharedValue(0);
          svRef = sv;
          useAnimatedReaction(
            () => sv.value >= 10,
            (now, prev) => { reactions.push([now, prev]); },
          );
          const style = useAnimatedStyle(() => ({
            opacity: sv.value / 10,
            transform: [{ translateX: sv.value }],
          }));
          return createElement(Animated.View, { testID: "box", style });
        }
        const root = createRoot(dom.window.document.getElementById("root")!);
        await act(async () => {
          root.render(createElement(Harness));
        });

        let finishedSpring = false;
        svRef.value = withSpring(10, { duration: 0 }, (done) => {
          if (done) runOnJS(() => { finishedSpring = true; })();
        });
        await Promise.resolve();
        expect(svRef.value).toBe(10);
        expect(finishedSpring).toBe(true);
        expect(reactions).toEqual([[true, false]]);
        const box = dom.window.document.querySelector('[data-testid="box"]') as HTMLElement;
        expect(box.style.opacity).toBe("1");
        expect(box.style.transform).toBe("translateX(10px)");

        let finishedTiming = false;
        svRef.value = withTiming(2, { duration: 0, easing: Easing.out(Easing.cubic) }, (done) => {
          if (done) scheduleOnRN(() => { finishedTiming = true; });
        });
        await Promise.resolve();
        expect(svRef.value).toBe(2);
        expect(finishedTiming).toBe(true);
        expect(reactions).toEqual([[true, false], [false, true]]);
        expect(box.style.opacity).toBe("0.2");
        expect(box.style.transform).toBe("translateX(2px)");

        svRef.value = withRepeat(withTiming(5, { duration: 0 }), 2, true);
        cancelAnimation(svRef);
        expect(typeof svRef.value).toBe("number");

        expect(FadeIn.delay(150).delayMs).toBe(150);
        expect(FadeInUp.springify().damping(22).kind).toBe("fadeUp");
        expect(String(ReduceMotion.System)).toBe("system");

        await act(async () => {
          root.unmount();
        });
      } finally {
        Object.assign(globalThis, { window: prevWindow, document: prevDocument, HTMLElement: prevHTMLElement });
      }
    });
  });
}
