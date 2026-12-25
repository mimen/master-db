import { expect, mock, test } from "bun:test";
import type { ReactNode, Ref } from "react";

import type { TestPlatform } from "@/lib/platform-refs.fixture";

if (process.env.COMMA_SEARCH_FIELD_CHILD !== "1") {
  test("a list's search reaches the server on both platforms, and stops when the list goes", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_SEARCH_FIELD_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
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
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  let platform: TestPlatform = "ios";
  type Host = { ref?: Ref<HTMLElement>; children?: ReactNode; onChangeText?: (text: string) => void };
  const Box = ({ ref, children }: Host) => createElement("div", { ref: useViewRef(platform, ref) }, children);
  let type: (text: string) => void = () => {};
  function TextInput({ ref, onChangeText }: Host) {
    const [letters, setLetters] = useState(0);
    type = (text) => { onChangeText?.(text); setLetters((count) => count + 1); };
    return createElement("input", { ref: useTextInputRef(platform, ref, letters) });
  }
  mock.module("react-native", () => ({ View: Box, Text: Box, Pressable: Box, TextInput, Platform: { get OS() { return platform; } }, StyleSheet: { create: <T,>(styles: T) => styles } }));
  mock.module("@expo/vector-icons/Ionicons", () => ({ default: () => null }));
  mock.module("@/hooks/use-layout-mode", () => ({ useLayoutMode: () => ({ wide: false }) }));
  mock.module("@/hooks/use-theme", () => ({ useTheme: () => ({}) }));
  mock.module("@/hooks/use-type", () => ({ useType: () => ({}) }));
  mock.module("@/lib/toast", () => ({ showToast: () => {} }));
  const asked: string[] = [];
  mock.module("@/lib/api", () => ({ api: { search: async (query: string, scope: { platform?: string }) => { if (!scope.platform) asked.push(`messages ${query}`); return []; } } }));
  mock.module("@/lib/identity", () => ({
    useListPeople: () => [], useAddPersonFromAirtable: () => async () => {},
    useSearchAirtableHumans: () => async ({ query }: { query: string }) => { asked.push(`contacts ${query}`); return []; },
  }));

  const { SidebarSearchField } = await import("./sidebar-search-field");
  const { useConversationSearch } = await import("@/components/conversations/use-conversation-search");
  const { useAirtableSearch } = await import("@/hooks/use-airtable-search");
  const { resetInboxFilters } = await import("@/lib/inbox-model");
  const field = (input: { value: string; onChangeText: (text: string) => void; onUnmount: () => void }) =>
    createElement(SidebarSearchField, { ...input, accessibilityLabel: "Search", onClear: () => {} });
  function Messages() {
    const search = useConversationSearch({ filters: resetInboxFilters(), onFiltersChange: () => {} });
    return field({ value: search.query, onChangeText: search.setQuery, onUnmount: search.cancelDeepSearch });
  }
  function Contacts() {
    const [query, setQuery] = useState("");
    const { search, cancel } = useAirtableSearch(() => {});
    return field({ value: query, onChangeText: (next) => { setQuery(next); search(next); }, onUnmount: cancel });
  }

  for (const os of ["ios", "web"] as const) for (const [name, List] of [["messages", Messages], ["contacts", Contacts]] as const) {
    test(`${os}: ${name} asks the server once the typing stops, and not after the list goes`, async () => {
      platform = os;
      asked.length = 0;
      const root = createRoot(document.createElement("div"));
      await act(async () => { root.render(createElement(List)); });
      for (const text of ["u", "um", "umb"]) await act(async () => type(text));
      await act(async () => { await Bun.sleep(400); });
      expect(asked).toEqual([`${name} umb`]);
      await act(async () => type("umbrella"));
      await act(async () => { root.unmount(); });
      await Bun.sleep(400);
      expect(asked).toEqual([`${name} umb`]);
    });
  }
}
