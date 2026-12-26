import { expect, mock, test } from "bun:test";

// Module mocks leak across files in one bun process, so the real test runs in a child, as safe-area.web.test.tsx does.
if (process.env.COMMA_ERROR_BOUNDARY_CHILD !== "1") {
  test("a crash is saved and offers Reload even when the crash screen's chunk cannot load", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir,
      env: { ...process.env, COMMA_ERROR_BOUNDARY_CHILD: "1" },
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

  const pass = (tag: string) => ({ children, accessibilityLabel }: { children?: unknown; accessibilityLabel?: string }) =>
    createElement(tag, { "aria-label": accessibilityLabel }, children as never);
  mock.module("react-native", () => ({ Platform: { OS: "web" }, Pressable: pass("button"), Text: pass("span"), View: pass("div") }));
  mock.module("./app-error-fallback", () => { throw new Error("chunk 404"); });

  test("without the chunk", async () => {
    const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost/" });
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true });
    console.error = () => undefined;
    const { AppErrorBoundary } = await import("./app-error-boundary");
    const Broken = () => { throw new Error("planted crash"); };
    const root = createRoot(dom.window.document.getElementById("root")!, { onCaughtError: () => undefined });
    await act(async () => { root.render(createElement(AppErrorBoundary, null, createElement(Broken))); });
    await act(async () => { await Bun.sleep(20); });

    expect(dom.window.document.querySelector("[aria-label='Reload app']")).not.toBeNull();
    expect(JSON.parse(dom.window.localStorage.getItem("imsg.lastCrash") ?? "null")).toMatchObject({ message: "planted crash" });
    await act(async () => { root.unmount(); });
  });
}
