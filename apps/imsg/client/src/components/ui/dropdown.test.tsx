import { expect, mock, test } from "bun:test";
import type { ReactNode, Ref } from "react";

if (process.env.COMMA_DROPDOWN_CHILD !== "1") {
  test("a dropdown whose menu can't load says so and stays closed until it is pressed again", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_DROPDOWN_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  }, 30_000);
} else {
  const { JSDOM } = await import("jsdom");
  const { act, createElement, useImperativeHandle } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const dom = new JSDOM("<div id='root'></div>");
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  type Measured = { measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => void; focus: () => void };
  function Pressable({ ref, children, onPress, ...props }: { ref?: Ref<Measured>; children?: ReactNode; onPress: () => void }) {
    useImperativeHandle(ref, () => ({ measureInWindow: (done) => done(0, 0, 100, 30), focus: () => {} }));
    return createElement("button", { onClick: onPress, "aria-expanded": (props as Record<string, boolean>)["aria-expanded"] }, children);
  }
  const Children = ({ children }: { children?: ReactNode }) => children;
  mock.module("react-native", () => ({ Pressable, View: Children, Text: Children, Platform: { OS: "web" }, StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 } }));
  mock.module("@expo/vector-icons/Ionicons", () => ({ default: () => null }));
  mock.module("@/hooks/use-theme", () => ({ useTheme: () => ({}) }));
  mock.module("@/hooks/use-type", () => ({ useTypeRamp: () => ({}) }));
  mock.module("@/lib/header-font", () => ({ toolbarTitle: {} }));
  const toasts: string[] = [];
  mock.module("@/lib/toast", () => ({ showToast: (text: string) => { toasts.push(text); } }));
  let online = false;
  mock.module("./dropdown-menu", () => ({
    loadDropdownMenu: async () => { if (!online) throw new Error("offline"); },
    DropdownMenu: ({ anchor }: { anchor: object | null }) => (anchor ? createElement("ul") : null),
  }));
  const { Dropdown } = await import("./dropdown");

  test("offline it says so, and back online a press opens it", async () => {
    const root = createRoot(document.getElementById("root")!);
    await act(async () => { root.render(createElement(Dropdown<string>, { label: "Sort", value: "a", options: [{ value: "a", label: "A" }], onChange: () => {} })); });
    const field = document.querySelector("button")!;
    await act(async () => field.click());
    expect(toasts).toEqual(["Couldn't open the menu. Try again."]);
    expect(field.getAttribute("aria-expanded")).toBe("false");
    online = true;
    await act(async () => field.click());
    expect(toasts).toHaveLength(1);
    expect(document.querySelectorAll("ul")).toHaveLength(1);
  });
}
