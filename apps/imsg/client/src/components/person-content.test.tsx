import { beforeEach, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";

if (process.env.COMMA_PERSON_CONTENT_CHILD !== "1") {
  test("editing a person's name keeps a display name chosen for them", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_PERSON_CONTENT_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  }, 30_000);
} else {
  const { JSDOM } = await import("jsdom");
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const dom = new JSDOM("<div id='root'></div>");
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  type Host = { children?: ReactNode; accessibilityLabel?: string; onChangeText?: (text: string) => void; onLayout?: (event: object) => void };
  const fields = new Map<string, (text: string) => void>();
  const buttons = new Map<string, () => void>();
  let layout: (event: object) => void = () => {};
  function Host({ children, accessibilityLabel, onChangeText, onLayout }: Host) {
    if (accessibilityLabel && onChangeText) fields.set(accessibilityLabel, onChangeText);
    layout = onLayout ?? layout;
    return createElement("div", null, typeof children === "function" ? null : children);
  }
  const Children = ({ children }: { children?: ReactNode }) => children;
  const nothing = () => null;
  mock.module("react-native", () => ({
    View: Host, Text: Host, Pressable: Host, TextInput: Host, ScrollView: Host, ActivityIndicator: nothing, Platform: { OS: "web" },
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
  }));
  mock.module("@expo/vector-icons/Ionicons", () => ({ default: nothing }));
  mock.module("@/hooks/use-theme", () => ({ useTheme: () => new Proxy({}, { get: () => "#000000" }) }));
  mock.module("@/hooks/use-chat-directory", () => ({ useChatDirectory: () => [] }));
  mock.module("@/lib/action-sheet", () => ({ useActionSheet: () => () => {} }));
  mock.module("@/lib/use-web-context-menu", () => ({ useWebContextMenu: () => () => {} }));
  mock.module("@/lib/copy-handle", () => ({ copyHandleAction: nothing, isCopyableHandle: () => false }));
  mock.module("@/lib/external-link", () => ({ openExternalUrl: async () => undefined }));
  mock.module("@/lib/toast", () => ({ showToast: () => {} }));
  mock.module("./avatar", () => ({ ChatAvatar: nothing, PersonAvatar: nothing }));
  mock.module("./contacts-add-panel", () => ({ ContactAddPanel: nothing }));
  mock.module("./contacts-theme", () => ({ EnterFromBelow: Children, HEADER_FONT: "serif" }));
  mock.module("./service-label", () => ({ ServiceDot: nothing }));
  mock.module("./person-relationship", () => ({ PersonRelationship: nothing }));
  mock.module("./contacts-ui", () => ({
    Card: Children, SectionHeader: nothing, TextAction: nothing, IconAction: nothing, ContactsTopBar: nothing, rowDivider: nothing,
    ContactsButton: ({ label, onPress }: { label: string; onPress: () => void }) => { buttons.set(label, onPress); return null; },
  }));
  let person: object = {};
  mock.module("@/hooks/use-person-view", () => ({ usePersonView: () => ({
    result: { found: true, normalized: "+16195550101", person, tags: [], events: [], identities: [] },
    sortedChats: [], canCall: false, handleMessage: () => {}, handleCall: () => {}, openChat: () => {},
  }) }));
  const renames: object[] = [];
  const unused = () => async () => null;
  mock.module("@/lib/identity", () => ({ useAddHandle: unused, useSetPrimaryHandle: unused, useRenamePerson: () => async (args: object) => { renames.push(args); } }));

  const { PersonContent } = await import("./person-content");
  const edit = async (names: object, changes: Record<string, string>) => {
    person = { _id: "p", normalized_phones: ["+16195550101"], normalized_emails: [], identity_count: 1, message_count: 0, is_self: false, ...names };
    const root = createRoot(document.createElement("div"));
    await act(async () => { root.render(createElement(PersonContent, { address: "+16195550101" })); });
    await act(async () => layout({ nativeEvent: { layout: { width: 900 } } }));
    await act(async () => buttons.get("Edit")!());
    for (const [label, text] of Object.entries(changes)) await act(async () => fields.get(label)!(text));
    await act(async () => buttons.get("Done")!());
    await act(async () => { root.unmount(); });
    return renames[0];
  };
  beforeEach(() => { renames.length = 0; });

  test("fixing a last name sends the chosen display name along, so the server doesn't rebuild it", async () => {
    expect(await edit({ display_name: "DJ Alex", first_name: "Alex", last_name: "Rivra" }, { Last: "Rivera" }))
      .toEqual({ personId: "p", last_name: "Rivera", display_name: "DJ Alex" });
  });

  test("a display name that is just first and last follows them", async () => {
    expect(await edit({ display_name: "Alex Rivra", first_name: "Alex", last_name: "Rivra" }, { Last: "Rivera" }))
      .toEqual({ personId: "p", last_name: "Rivera" });
  });

  test("someone with only a display name is renamed by filling in first and last", async () => {
    expect(await edit({ display_name: "DJ Alex" }, { First: "Alex", Last: "Rivera" }))
      .toEqual({ personId: "p", first_name: "Alex", last_name: "Rivera" });
  });

  test("an edit to neither name leaves the display name out", async () => {
    expect(await edit({ display_name: "DJ Alex", first_name: "Alex" }, { Organization: "AUF" }))
      .toEqual({ personId: "p", organization: "AUF" });
  });
}
