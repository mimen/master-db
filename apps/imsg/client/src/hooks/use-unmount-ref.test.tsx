import { expect, mock, test } from "bun:test";
import type { ConversationId } from "@shared/types";
import type { ReactNode, Ref } from "react";

import type { TestPlatform } from "@/lib/platform-refs.fixture";

if (process.env.COMMA_UNMOUNT_REF_CHILD !== "1") {
  test("work a component leaves for its unmount runs then, and never on a re-render", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_UNMOUNT_REF_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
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
  type Host = { ref?: Ref<HTMLElement>; children?: ReactNode; onPress?: () => void; onChangeText?: (text: string) => void; accessibilityLabel?: string };
  const host = (tag: string) => function Host({ ref, children, onPress, accessibilityLabel }: Host) {
    return createElement(tag, { ref: useViewRef(platform, ref), onClick: onPress, "aria-label": accessibilityLabel }, typeof children === "function" ? null : children);
  };
  let type: (text: string) => void = () => {};
  function TextInput({ ref, onChangeText }: Host) {
    const [letters, setLetters] = useState(0);
    type = (text) => { onChangeText?.(text); setLetters((count) => count + 1); };
    return createElement("textarea", { ref: useTextInputRef(platform, ref, letters) });
  }
  mock.module("react-native", () => ({
    View: host("div"), Text: host("span"), Pressable: host("button"), ScrollView: host("div"),
    TextInput,
    ActivityIndicator: () => null, Platform: { get OS() { return platform; }, select: (options: Record<string, unknown>) => options[platform] ?? options.default },
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1, absoluteFill: {}, flatten: (style: unknown) => style },
  }));
  mock.module("@expo/vector-icons/Ionicons", () => ({ default: () => null }));
  mock.module("@/hooks/use-theme", () => ({ useTheme: () => new Proxy({}, { get: () => "#000000" }) }));
  mock.module("@/hooks/use-type", () => ({ useTypeRamp: () => new Proxy({}, { get: () => 12 }) }));
  mock.module("@/hooks/use-layout-mode", () => ({ useLayoutMode: () => ({ wide: false }) }));
  mock.module("@/lib/toast", () => ({ showToast: () => {} }));
  const searches: string[] = [];
  const mutations: unknown[] = [];
  mock.module("@/lib/identity", () => ({
    useSearchEvents: () => async ({ query }: { query: string }) => { searches.push(query); return []; },
    convexClient: { mutation: async (_: unknown, args: unknown) => { mutations.push(args); } },
  }));

  const nothing = () => null;
  const chips: Record<string, { onChangeText: (text: string) => void; onBlur: () => void }> = {};
  let closeSheet = () => {};
  mock.module("@/components/compose-sheet", () => ({ FromChip: nothing, SheetField: nothing, SheetFooter: nothing, WEB_INPUT: {},
    ChipField: ({ label, input }: { label: string; input: (typeof chips)[string] }) => { chips[label] = input; return null; },
    ComposeSheet: ({ children, onClose }: { children: ReactNode; onClose: () => void }) => { closeSheet = onClose; return children; } }));
  mock.module("@/components/schedule-editor", () => ({ ScheduleEditor: nothing }));
  mock.module("@/lib/action-sheet", () => ({ useActionSheet: () => () => {}, pressAnchor: () => ({}) }));
  mock.module("@/lib/convex-commands", () => ({ runCommand: async () => ({}) }));

  const mount = async (node: ReactNode) => {
    const root = createRoot(document.getElementById("root")!);
    await act(async () => { root.render(node); });
    return { render: (next: ReactNode) => act(async () => { root.render(next); }), unmount: () => act(async () => { root.unmount(); }) };
  };
  const wait = (ms: number) => act(async () => { await Bun.sleep(ms); });

  const { useUnmountRef } = await import("./use-unmount-ref");
  const { CrmEventsEditor } = await import("@/components/crm-events-editor");
  const { QuestionCard } = await import("@/components/agent/question-card");
  const { EmailComposer } = await import("@/components/email-composer");
  const { getSavedEmailReply } = await import("@/lib/email-reply-drafts");

  const source = { guid: "m1", name: "Sam Lee", date: 1, text: "Load in at 6?", from: { address: "sam@example.com", name: "Sam Lee" }, to: [], cc: [], isFromMe: false };
  const email = (conversationId: string, start: object, hasDraft = false) => createElement(EmailComposer, { conversationId, accountId: "a", mailboxes: [], subject: "Load-in",
    self: new Set<string>(), hasDraft, onClose: () => {}, start: { replyTo: source, ...start } } as never);

  for (const os of ["ios", "web"] as const) {
    test(`${os}: the last render's work runs once, when the component goes`, async () => {
      platform = os;
      const ran: number[] = [];
      let bump = () => {};
      const View = host("div");
      function Probe() {
        const [count, setCount] = useState(0);
        bump = () => setCount((value) => value + 1);
        return createElement(View, { ref: useUnmountRef(() => ran.push(count)) as unknown as Ref<HTMLElement> });
      }
      const view = await mount(createElement(Probe));
      await act(async () => bump());
      await act(async () => bump());
      expect(ran).toEqual([]);
      await view.unmount();
      expect(ran).toEqual([2]);
    });

    test(`${os}: searching for an event to link searches, and closing the card stops a search still waiting`, async () => {
      platform = os;
      searches.length = 0;
      const view = await mount(createElement(CrmEventsEditor, { events: [], onLink: async () => {}, onUnlink: () => {} }));
      await act(async () => type("new year"));
      await wait(250);
      expect(searches).toEqual(["new year"]);
      await act(async () => type("umbrella"));
      await view.unmount();
      await Bun.sleep(250);
      expect(searches).toEqual(["new year"]);
    });

    test(`${os}: a half-written email reply is kept when its thread closes, and an erased one is not`, async () => {
      platform = os;
      const conversationId = `thread-${os}` as ConversationId;
      const composer = (text?: string) => email(conversationId, { mode: "replyAll", ...(text ? { text } : {}) });
      const first = await mount(composer());
      await act(async () => type("Half of a long answer"));
      await first.unmount();
      expect(getSavedEmailReply(conversationId)).toMatchObject({ mode: "replyAll", text: "Half of a long answer" });
      // Looked at again and left alone, it is still there.
      await (await mount(composer("Half of a long answer"))).unmount();
      expect(getSavedEmailReply(conversationId)).toMatchObject({ text: "Half of a long answer" });
      const second = await mount(composer("Half of a long answer"));
      await act(async () => type(""));
      await second.unmount();
      expect(getSavedEmailReply(conversationId)).toBeNull();
    });

    test(`${os}: an agent's draft left untouched is not kept, so its next version is what opens`, async () => {
      platform = os;
      const conversationId = `draft-${os}` as ConversationId;
      const composer = email(conversationId, { mode: "reply", text: "Six works.", note: "Check the time", files: [] }, true);
      await (await mount(composer)).unmount();
      expect(getSavedEmailReply(conversationId)).toBeNull();
      const edited = await mount(composer);
      await act(async () => type("Six works, see you there."));
      await edited.unmount();
      expect(getSavedEmailReply(conversationId)).toMatchObject({ text: "Six works, see you there." });
    });

    test(`${os}: a reply typed and erased again is not kept`, async () => {
      platform = os;
      const view = await mount(email(`erased-${os}`, { mode: "reply" }));
      for (const text of ["H", "He", "H", ""]) await act(async () => type(text));
      await view.unmount();
      expect(getSavedEmailReply(`erased-${os}` as ConversationId)).toBeNull();
    });

    test(`${os}: a forward leaves the thread's half-written reply and its agent draft alone`, async () => {
      platform = os;
      const thread = `forward-${os}`;
      const reply = await mount(email(thread, { mode: "reply" }));
      await act(async () => type("Half of a long answer"));
      await reply.unmount();
      const left = await mount(email(thread, { mode: "forward", files: [] }, true));
      await act(async () => chips.To!.onChangeText("sam@example.com,"));
      await left.unmount();
      expect(getSavedEmailReply(thread as ConversationId)).toMatchObject({ text: "Half of a long answer" });
      const closed = await mount(email(thread, { mode: "forward", files: [] }, true));
      await act(async () => closeSheet());
      await closed.unmount();
      expect(getSavedEmailReply(thread as ConversationId)).toMatchObject({ text: "Half of a long answer" });
      expect(mutations).toEqual([]);
    });

    test(`${os}: tabbing through To and Cc does not make an agent's draft the user's own`, async () => {
      platform = os;
      const view = await mount(email(`tabbed-${os}`, { mode: "reply", text: "Six works.", files: [] }, true));
      await act(async () => chips.To!.onBlur());
      await act(async () => chips.Cc!.onBlur());
      await view.unmount();
      expect(getSavedEmailReply(`tabbed-${os}` as ConversationId)).toBeNull();
    });

    test(`${os}: picking the only answer sends it, and leaving first does not`, async () => {
      platform = os;
      const answers: unknown[] = [];
      const question = { question: "Which door?", header: "Door", multiSelect: false, options: [{ label: "Front", description: "" }, { label: "Back", description: "" }] };
      const entry = { kind: "question", key: "q", ordinal: 1, status: "pending", questions: [question] } as never;
      const card = () => createElement(QuestionCard, { entry, shortcuts: false, onAnswer: async (answer: unknown) => { answers.push(answer); } } as never);
      const pick = async () => {
        const option = [...document.querySelectorAll("button")].find((button) => button.textContent?.includes("Front") || button.getAttribute("aria-label")?.includes("Front"));
        if (!option) throw new Error("no option to pick");
        await act(async () => option.click());
      };
      const view = await mount(card());
      await pick();
      await wait(600);
      expect(answers).toEqual([{ "Which door?": "Front" }]);
      await view.unmount();
      const second = await mount(card());
      await pick();
      await second.unmount();
      await Bun.sleep(600);
      expect(answers).toHaveLength(1);
    });
  }
}
