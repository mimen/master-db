import { createRequire } from "node:module";

import { expect, mock, test } from "bun:test";
import type { ConversationId } from "@shared/types";
import type { ReactNode, Ref } from "react";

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
  // Loaded with require: react-native-web ships no types for its own modules.
  const useMergeRefs = createRequire(import.meta.url)("react-native-web/dist/cjs/modules/useMergeRefs") as (...refs: unknown[]) => Ref<HTMLElement>;
  const dom = new JSDOM("<div id='root'></div>");
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  /** The iPhone hands a ref straight to React. The web passes it through react-native-web's own merge, which drops a returned cleanup. */
  let platform: "ios" | "web" = "ios";
  type Host = { ref?: Ref<HTMLElement>; children?: ReactNode; onPress?: () => void; onChangeText?: (text: string) => void; accessibilityLabel?: string };
  const host = (tag: string) => function Host({ ref, children, onPress, accessibilityLabel }: Host) {
    const merged = useMergeRefs(ref);
    return createElement(tag, { ref: platform === "web" ? merged : ref, onClick: onPress, "aria-label": accessibilityLabel }, typeof children === "function" ? null : children);
  };
  let type: (text: string) => void = () => {};
  const Input = host("textarea");
  mock.module("react-native", () => ({
    View: host("div"), Text: host("span"), Pressable: host("button"), ScrollView: host("div"),
    TextInput: (props: Host) => { type = props.onChangeText ?? type; return createElement(Input, props); },
    ActivityIndicator: () => null, Platform: { get OS() { return platform; }, select: (options: Record<string, unknown>) => options[platform] ?? options.default },
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1, absoluteFill: {}, flatten: (style: unknown) => style },
  }));
  mock.module("@expo/vector-icons/Ionicons", () => ({ default: () => null }));
  mock.module("@/hooks/use-theme", () => ({ useTheme: () => new Proxy({}, { get: () => "#000000" }) }));
  mock.module("@/hooks/use-type", () => ({ useTypeRamp: () => new Proxy({}, { get: () => 12 }) }));
  mock.module("@/hooks/use-layout-mode", () => ({ useLayoutMode: () => ({ wide: false }) }));
  mock.module("@/lib/toast", () => ({ showToast: () => {} }));
  const searches: string[] = [];
  mock.module("@/lib/identity", () => ({ useSearchEvents: () => async ({ query }: { query: string }) => { searches.push(query); return []; } }));

  const nothing = () => null;
  mock.module("@/components/compose-sheet", () => ({ ChipField: nothing, FromChip: nothing, SheetField: nothing, SheetFooter: nothing, WEB_INPUT: {},
    ComposeSheet: ({ children }: { children: ReactNode }) => children }));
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

  for (const os of ["ios", "web"] as const) {
    test(`${os}: the last render's work runs once, when the component goes`, async () => {
      platform = os;
      const ran: number[] = [];
      let bump = () => {};
      const View = host("div");
      function Probe() {
        const [count, setCount] = useState(0);
        bump = () => setCount((value) => value + 1);
        return createElement(View, { ref: useUnmountRef(() => ran.push(count)) });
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
      const source = { guid: "m1", name: "Sam Lee", date: 1, text: "Load in at 6?", from: { address: "sam@example.com", name: "Sam Lee" }, to: [], cc: [], isFromMe: false };
      const composer = (text?: string, note?: string) => createElement(EmailComposer, { conversationId, accountId: "a", mailboxes: [], subject: "Load-in", self: new Set<string>(),
        hasDraft: false, onClose: () => {}, start: { mode: "replyAll", replyTo: source, ...(text ? { text } : {}), ...(note ? { note } : {}) } } as never);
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
      const source = { guid: "m1", name: "Sam Lee", date: 1, text: "Load in at 6?", from: { address: "sam@example.com", name: "Sam Lee" }, to: [], cc: [], isFromMe: false };
      const composer = createElement(EmailComposer, { conversationId, accountId: "a", mailboxes: [], subject: "Load-in", self: new Set<string>(),
        hasDraft: true, onClose: () => {}, start: { mode: "reply", replyTo: source, text: "Six works.", note: "Check the time", files: [] } } as never);
      await (await mount(composer)).unmount();
      expect(getSavedEmailReply(conversationId)).toBeNull();
      const edited = await mount(composer);
      await act(async () => type("Six works, see you there."));
      await edited.unmount();
      expect(getSavedEmailReply(conversationId)).toMatchObject({ text: "Six works, see you there." });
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
