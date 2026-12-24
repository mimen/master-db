import { createRequire } from "node:module";

import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { ComponentType, ReactNode } from "react";

if (process.env.COMMA_DISPATCHER_CHILD !== "1") {
  test("shortcuts answer behind a side pane, not behind a dialog, and Enter follows J and K", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_DISPATCHER_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  }, 30_000);
} else {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost/", pretendToBeVisual: true });
  const { window } = dom;
  Object.assign(globalThis, {
    window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, ShadowRoot: window.ShadowRoot,
    getComputedStyle: window.getComputedStyle.bind(window), requestAnimationFrame: window.requestAnimationFrame.bind(window), cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  // After the page exists: React picks how it listens for typing when it loads.
  const { act, createElement, Fragment } = await import("react");
  const { createRoot } = await import("react-dom/client");
  // jsdom lays nothing out, and the dispatcher skips a dialog that takes no room.
  window.HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;

  // The real react-native-web, so the pane and the dialogs carry the roles its Modal gives them. Loaded with require: it ships no types.
  const web = createRequire(import.meta.url)("react-native-web") as { Text: ComponentType<{ children?: ReactNode }> };
  mock.module("react-native", () => web);
  mock.module("@react-native-async-storage/async-storage", () => ({ default: { getItem: async () => null, setItem: async () => undefined } }));
  mock.module("@/constants/theme", () => ({ CardShadow: {} }));
  mock.module("@/hooks/use-theme", () => ({ useTheme: () => new Proxy({}, { get: () => "#000000" }) }));
  mock.module("@/hooks/use-triage-theme", () => ({ useTriageTheme: () => new Proxy({}, { get: () => "#000000" }) }));
  const reanimated = await import("@/lib/reanimated.web");
  mock.module("react-native-reanimated", () => reanimated);

  const { DesktopUtilityPane } = await import("@/components/desktop-split");
  const { OverlayShell } = await import("@/components/overlay-shell");
  const { setKeyboardRuntime, setListMode } = await import("./controller");
  const { installKeyboardDispatcher } = await import("./dispatcher");

  let ran: string[] = [];
  const press = (key: string, metaKey = false) => act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new window.KeyboardEvent("keydown", { key, metaKey, bubbles: true, cancelable: true }));
  });
  let close = () => {};
  const show = async (node: ReactNode) => {
    const root = createRoot(document.getElementById("root")!);
    await act(async () => { root.render(node); });
    close = () => root.unmount();
  };
  const noop = () => {};
  const pane = createElement(DesktopUtilityPane, { key: "pane", open: true, onClose: noop, children: createElement(web.Text, null, "Details") });
  const dialog = createElement(OverlayShell, { key: "dialog", visible: true, onClose: noop, children: createElement(web.Text, null, "New message") });

  let uninstall = noop;
  beforeEach(() => {
    ran = [];
    setKeyboardRuntime({
      toggleDetails: () => ran.push("details"),
      settleSelected: () => ran.push("settle"),
      // As the Messages workspace does it.
      moveSelection: (delta: number) => { setListMode(true); ran.push(delta > 0 ? "next" : "previous"); },
      activateSelection: () => ran.push("open"),
    } as unknown as Parameters<typeof setKeyboardRuntime>[0]);
    uninstall = installKeyboardDispatcher();
  });
  afterEach(async () => {
    uninstall();
    setKeyboardRuntime(null);
    setListMode(false);
    await act(async () => close());
    close = noop;
    document.getElementById("root")!.replaceChildren();
  });
  const threeKeys = async () => {
    await press("i", true);
    await press("e", true);
    await press("ArrowDown", true);
    return ran;
  };

  test("⌘I, ⌘E and ⌘↓ answer while the side pane is an overlay", async () => {
    await show(pane);
    const content = document.querySelector('[data-testid="desktop-utility-pane-content"]');
    expect(content?.closest('[role="dialog"]')).not.toBeNull();
    expect(await threeKeys()).toEqual(["details", "settle", "next"]);
  });

  test("they stay quiet behind a dialog", async () => {
    await show(dialog);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(await threeKeys()).toEqual([]);
  });

  test("they stay quiet behind a dialog opened over the side pane", async () => {
    await show(createElement(Fragment, null, pane, dialog));
    expect(document.querySelector('[data-testid="desktop-utility-pane-content"]')).not.toBeNull();
    expect(await threeKeys()).toEqual([]);
  });

  const focus = async (node: ReactNode, selector: string) => {
    await show(node);
    const control = document.querySelector<HTMLElement>(selector)!;
    control.focus();
    expect(document.activeElement).toBe(control);
    return control;
  };

  test("Enter opens the row J stepped to, not the tab clicked before", async () => {
    await focus(createElement("div", { role: "tab", tabIndex: 0 }, "To review"), '[role="tab"]');
    await press("j");
    await press("j");
    await press("Enter");
    expect(ran).toEqual(["next", "next", "open"]);
  });

  test("Enter still belongs to a tab or button nobody stepped away from", async () => {
    await focus(createElement("button", null, "Details"), "button");
    setListMode(true);
    await press("Enter");
    expect(ran).toEqual([]);
  });

  test("⌘↓ from the composer keeps the caret there", async () => {
    const field = await focus(createElement("textarea"), "textarea");
    await press("ArrowDown", true);
    expect(ran).toEqual(["next"]);
    expect(document.activeElement).toBe(field);
  });
}
