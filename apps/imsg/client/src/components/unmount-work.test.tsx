import { expect, mock, test } from "bun:test";
import type { ReactNode, Ref } from "react";

import type { TestPlatform } from "@/lib/platform-refs.fixture";

if (process.env.COMMA_UNMOUNT_WORK_CHILD !== "1") {
  test("a contact's note and a sidebar drag finish when their component goes, and not before", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_UNMOUNT_WORK_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  }, 30_000);
} else {
  const { JSDOM } = await import("jsdom");
  const { act, createElement, useState } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { useTextInputRef, useViewRef } = await import("@/lib/platform-refs.fixture");
  const dom = new JSDOM("<div id='root'></div>");
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, AbortController: dom.window.AbortController });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  let platform: TestPlatform = "ios";
  type Host = { ref?: Ref<HTMLElement>; children?: ReactNode; editable?: boolean; onChangeText?: (text: string) => void; onResponderGrant?: (event: object) => void };
  let type: (text: string) => void = () => {};
  let grant: (event: object) => void = () => {};
  function Host({ ref, children, onResponderGrant }: Host) {
    grant = onResponderGrant ?? grant;
    return createElement("div", { ref: useViewRef(platform, ref) }, typeof children === "function" ? null : children);
  }
  function TextInput({ ref, editable = true, onChangeText }: Host) {
    const [letters, setLetters] = useState(0);
    type = (text) => { if (!editable) return; onChangeText?.(text); setLetters((count) => count + 1); };
    return createElement("textarea", { ref: useTextInputRef(platform, ref, letters) });
  }
  mock.module("react-native", () => ({
    View: Host, Text: Host, Pressable: Host, TextInput, ScrollView: Host, ActivityIndicator: () => null, Platform: { get OS() { return platform; } },
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
  }));
  mock.module("@expo/vector-icons/Ionicons", () => ({ default: () => null }));
  mock.module("@/hooks/use-theme", () => ({ useTheme: () => new Proxy({}, { get: () => "#000000" }) }));
  mock.module("@/hooks/use-guest-lists", () => ({ useGuestLists: () => ({ events: [] }) }));
  mock.module("@/lib/toast", () => ({ showToast: () => {} }));
  mock.module("./crm-events-editor", () => ({ CrmEventsEditor: () => null }));
  mock.module("./guest-list-quick-add", () => ({ GuestListRows: () => null }));
  const Children = ({ children }: { children?: ReactNode }) => children;
  mock.module("./person-controls", () => ({ ContactsDropdown: () => null, ContactsSwitch: () => null }));
  mock.module("./contacts-ui", () => ({ Card: Children, SectionHeader: () => null, TextAction: () => null, rowDivider: () => null }));
  const saved: string[] = [];
  const unused = () => async () => null;
  mock.module("@/lib/identity", () => ({
    useAddTag: unused, useLinkEvent: unused, useRemoveTag: unused, useSetFavorite: unused, useSetPriority: unused, useUnlinkEvent: unused,
    useSetNotes: () => async ({ notes }: { notes: string }) => { saved.push(notes); },
  }));

  const mount = async (node: ReactNode) => {
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => { root.render(node); });
    return () => act(async () => { root.unmount(); });
  };
  const { PersonRelationship } = await import("./person-relationship");
  const { SidebarResizeHandle } = await import("./sidebar/sidebar-resize-handle");

  const card = (note: { notes: string | undefined; notesLoaded: boolean }) =>
    createElement(PersonRelationship, { personId: "p", isFavorite: false, tags: [], events: [], grouped: false, guest: { events: [] }, ...note } as never);

  for (const os of ["ios", "web"] as const) {
    test(`${os}: a note is saved once when its card closes, not on every letter`, async () => {
      platform = os;
      saved.length = 0;
      const unmount = await mount(card({ notes: "Door", notesLoaded: true }));
      for (const text of ["Door c", "Door co", "Door code"]) await act(async () => type(text));
      expect(saved).toEqual([]);
      await unmount();
      expect(saved).toEqual(["Door code"]);
    });

    test(`${os}: typing before the stored note has loaded can't replace it`, async () => {
      platform = os;
      saved.length = 0;
      const unmount = await mount(card({ notes: undefined, notesLoaded: false }));
      await act(async () => type("Door code"));
      await unmount();
      expect(saved).toEqual([]);
    });
  }

  test("a drag goes on through the renders it causes, and ends with the pointer, a lost pointer, or the sidebar", async () => {
    platform = "web";
    const widths: number[] = [];
    function Sidebar() {
      const [width, setWidth] = useState(300);
      return createElement(SidebarResizeHandle, { width, onResize: (next: number) => { widths.push(next); setWidth(next); } });
    }
    const fire = (name: string, pageX = 0) => act(async () => { window.dispatchEvent(Object.assign(new dom.window.Event(name), { pageX })); });
    const start = (pageX: number) => act(async () => grant({ nativeEvent: { pageX } }));
    const unmount = await mount(createElement(Sidebar));
    document.body.style.userSelect = "text";
    await start(300);
    expect(document.body.style.userSelect).toBe("none");
    for (const x of [310, 320, 330]) await fire("pointermove", x);
    expect(widths).toEqual([310, 320, 330]);
    for (const end of ["pointerup", "pointercancel", "blur"]) {
      await fire(end);
      expect(document.body.style.userSelect).toBe("text");
      await fire("pointermove", 400);
      expect(widths).toHaveLength(3);
      await start(330);
    }
    await unmount();
    expect(document.body.style.userSelect).toBe("text");
    await fire("pointermove", 500);
    expect(widths).toHaveLength(3);
  });
}
