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

        // Regression: infinite repeat with instant inner timing must settle and stop instead of microtask-spinning.
        let instantRepeatDone = false;
        svRef.value = 0;
        svRef.value = withRepeat(withTiming(1, { duration: 0 }), -1, true, (done) => {
          instantRepeatDone = Boolean(done);
        });
        await Promise.resolve();
        expect(svRef.value).toBe(1);
        expect(instantRepeatDone).toBe(true);

        // Regression: cancelAnimation must stop an infinite repeat even after multiple cycles have completed.
        const prevRaf = globalThis.requestAnimationFrame;
        const prevCancelRaf = globalThis.cancelAnimationFrame;
        const prevNow = performance.now.bind(performance);
        let clock = 0;
        let nextId = 1;
        const rafQueue = new Map<number, FrameRequestCallback>();
        globalThis.requestAnimationFrame = (cb) => {
          const id = nextId++;
          rafQueue.set(id, cb);
          return id;
        };
        globalThis.cancelAnimationFrame = (id) => {
          if (typeof id === "number") rafQueue.delete(id);
        };
        performance.now = () => clock;
        try {
          const tick = (ms: number) => {
            clock += ms;
            const pending = [...rafQueue.entries()];
            rafQueue.clear();
            for (const [, cb] of pending) cb(clock);
          };
          svRef.value = 0;
          svRef.value = withRepeat(withTiming(360, { duration: 100 }), -1);
          tick(50);
          tick(60); // completes cycle 1, starts cycle 2
          tick(50); // mid cycle 2
          cancelAnimation(svRef);
          const valueAtCancel = svRef.value;
          tick(50);
          tick(60);
          expect(svRef.value).toBe(valueAtCancel);
          expect(rafQueue.size).toBe(0);
        } finally {
          globalThis.requestAnimationFrame = prevRaf;
          globalThis.cancelAnimationFrame = prevCancelRaf;
          performance.now = prevNow;
        }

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
