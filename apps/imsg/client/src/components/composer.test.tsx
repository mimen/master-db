import { beforeEach, expect, mock, test } from "bun:test";
import type { ConversationId, Message } from "@shared/types";
import type { ReactNode, Ref } from "react";

import type { TestPlatform } from "@/lib/platform-refs.fixture";

if (process.env.COMMA_COMPOSER_CHILD !== "1") {
  test("the composer keeps what did not go out, and nothing that did", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_COMPOSER_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  }, 30_000);
} else {
  const { JSDOM } = await import("jsdom");
  const { act, createElement, useEffect, useRef, useState } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { useTextInputRef, useViewRef } = await import("@/lib/platform-refs.fixture");
  const dom = new JSDOM("<div id='root'></div>");
  Object.defineProperty(dom.window, "innerWidth", { value: 500 });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  let platform: TestPlatform = "ios";
  type Host = { ref?: Ref<HTMLElement>; children?: ReactNode; value?: string; accessibilityLabel?: string; onPress?: () => void; onPressIn?: () => void; onPressOut?: (event: object) => void; onChangeText?: (text: string) => void };
  /** The controls on screen, by their label. */
  const controls = new Map<string, Host>();
  let field: Host = {};
  const host = (tag: string) => function Host(props: Host) {
    const view = useViewRef(platform, props.ref);
    const input = useTextInputRef(platform, props.ref, props.value?.length ?? 0);
    if (props.accessibilityLabel) controls.set(props.accessibilityLabel, props);
    if (props.onChangeText) field = props;
    return createElement(tag, {
      ref: tag === "textarea" ? input : view, "aria-label": props.accessibilityLabel,
      ...(tag === "textarea" ? { value: props.value, readOnly: true } : {}),
    }, tag === "textarea" || typeof props.children === "function" ? null : props.children);
  };
  const View = host("div");
  const nothing = () => null;
  mock.module("react-native", () => ({
    View, Text: host("span"), Pressable: host("button"), TextInput: host("textarea"), FlatList: nothing,
    Platform: { get OS() { return platform; }, select: (options: Record<string, unknown>) => options[platform] ?? options.default },
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1, absoluteFill: {} },
  }));
  mock.module("react-native-reanimated", () => ({ default: { View }, useAnimatedStyle: () => ({}), useSharedValue: (value: unknown) => ({ value }), withSpring: (value: unknown) => value }));
  mock.module("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
  mock.module("@react-native-async-storage/async-storage", () => ({ default: { getItem: async () => null, setItem: async () => undefined, removeItem: async () => undefined, getAllKeys: async () => [] } }));
  mock.module("@expo/vector-icons/Ionicons", () => ({ default: nothing }));
  mock.module("expo-image", () => ({ Image: nothing }));
  mock.module("expo-location", () => ({}));
  mock.module("expo-file-system/legacy", () => ({ deleteAsync: async () => undefined }));
  mock.module("@/constants/theme", () => ({ HOVER_DIM: 1, PRESS_DIM: 1, Radii: {} }));
  mock.module("@/constants/springs", () => ({ useSpring: () => ({}) }));
  mock.module("@/hooks/use-theme", () => ({ useTheme: () => new Proxy({}, { get: () => "#000000" }) }));
  mock.module("@/hooks/use-type", () => ({ useType: () => new Proxy({}, { get: () => 12 }) }));
  mock.module("@/hooks/use-layout-mode", () => ({ useLayoutMode: () => ({ wide: false }) }));
  mock.module("@/hooks/use-keyboard-height", () => ({ useKeyboardVisible: () => false }));
  mock.module("@/hooks/use-route-support", () => ({ useRouteSupport: () => () => ({ ok: true }) }));
  mock.module("@/hooks/use-composer-draft", () => ({ useComposerDraft: () => ({ draft: null, removeAttachment: () => {}, onFocus: () => {}, onBlur: () => {} }) }));
  mock.module("@/lib/haptics", () => ({ hapticSend: () => {}, hapticFailure: () => {} }));
  mock.module("@/lib/sounds", () => ({ playSend: () => {} }));
  mock.module("@/lib/presence-api", () => ({ setTyping: async () => undefined, useRouteStatus: () => null }));
  mock.module("@/lib/ai-api", () => ({ sendWithSuggestionFeedback: (send: () => Promise<unknown>) => send() }));
  mock.module("@/lib/api", () => ({ api: {} }));
  mock.module("./avatar", () => ({ PersonAvatar: nothing }));
  mock.module("./overlay-shell", () => ({ OverlayShell: nothing }));
  mock.module("./schedule-editor", () => ({ ScheduleEditor: nothing }));
  mock.module("./suggestion-shelf", () => ({ SuggestionAlternates: nothing, useReplySuggestions: () => ({ slots: { kind: "hidden" } }) }));
  mock.module("./motion/morph-send-button", () => ({ MorphSendButton: ({ onPress }: Host) => { controls.set("Send", { onPress }); return null; } }));
  const toasts: string[] = [];
  mock.module("@/lib/toast", () => ({ showToast: (text: string) => { toasts.push(text); } }));
  let sheet: { label: string; onPress: () => void }[] = [];
  mock.module("@/lib/action-sheet", () => ({ useActionSheet: () => ({ actions }: { actions: typeof sheet }) => { sheet = actions; } }));
  let later = 0;
  const realNow = Date.now;
  Date.now = () => realNow() + later;
  let picked = 0;
  mock.module("@/lib/attachment-pickers", () => ({ pickPhotos: async () => [{ uri: `file://photo-${++picked}.jpg`, name: `photo-${picked}.jpg`, mime: "image/jpeg", isImage: true, cleanup: null }] }));
  type Upload = { filename: string; caption?: string; done: () => void; fail: (error?: Error) => void };
  let uploads: Upload[] = [];
  mock.module("@/lib/attachment-upload", () => ({
    uploadAndSendAttachment: (_chat: string, { filename, caption }: Upload) => new Promise((resolve, reject) => {
      uploads.push({ filename, ...(caption ? { caption } : {}), done: () => resolve(null), fail: (error = new Error("offline")) => reject(error) });
    }),
  }));

  /** The microphone, as the page or the phone sees it. `answer` settles the oldest request still waiting for it. */
  const microphone = { asked: [] as { grant: () => void; refuse: () => void }[], open: 0, recording: false };
  const answer = (how: "grant" | "refuse") => act(async () => { microphone.asked.shift()![how](); await Bun.sleep(0); });
  const ask = <T,>(granted: () => T) => new Promise<T>((resolve, reject) => {
    microphone.asked.push({ grant: () => resolve(granted()), refuse: () => reject(new Error("denied")) });
  });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices: { getUserMedia: () => ask(() => {
    let live = true;
    microphone.open++;
    return { getTracks: () => [{ stop: () => { if (live) microphone.open--; live = false; } }] };
  }) } } });
  class Recorder extends dom.window.EventTarget {
    static isTypeSupported = () => true;
    state = "inactive";
    start() { this.state = "recording"; microphone.recording = true; this.dispatchEvent(new dom.window.Event("start")); }
    stop() { this.state = "inactive"; microphone.recording = false; this.dispatchEvent(new dom.window.Event("stop")); }
  }
  Object.assign(globalThis, { MediaRecorder: Recorder });
  const webAudio = await import("@/lib/web-shims/audio.web");
  /** The phone's recorder is released with the composer, and refuses to be used after. */
  function usePhoneRecorder() {
    const released = useRef(false);
    useEffect(() => () => { released.current = true; microphone.recording = false; }, []);
    const touch = () => { if (released.current) throw new Error("Cannot use a released recorder"); };
    return useRef({
      uri: "file://memo.m4a", prepareToRecordAsync: async () => touch(), record: () => { touch(); microphone.recording = true; }, stop: async () => { touch(); microphone.recording = false; },
    }).current;
  }
  const recorders = { ios: usePhoneRecorder, web: webAudio.useAudioRecorder };
  mock.module("expo-audio", () => ({
    RecordingPresets: webAudio.RecordingPresets,
    AudioModule: { requestRecordingPermissionsAsync: () => platform === "web" ? webAudio.AudioModule.requestRecordingPermissionsAsync() : ask(() => ({ granted: true })) },
    useAudioRecorder: (options: object) => recorders[platform](options),
    useAudioRecorderState: (recorder: InstanceType<typeof webAudio.WebAudioRecorder>) => platform === "web" ? webAudio.useAudioRecorderState(recorder) : { isRecording: microphone.recording },
  }));

  const { pendingSends } = await import("@/lib/pending-sends");
  const { getDraft, setDraft } = await import("@/lib/drafts");
  let texts: { text: string; replyTo?: { guid: string } | null }[] = [];
  Object.assign(pendingSends, { send: async (_chat: unknown, draft: (typeof texts)[number]) => { texts.push(draft); } });
  const { UnknownCommandError } = await import("@/lib/command-results");
  const { Composer } = await import("./composer");

  const ONE = "one" as ConversationId;
  const TWO = "two" as ConversationId;
  const target = (guid: string) => ({ guid, text: `Message ${guid}`, isFromMe: false }) as Message;
  let reply: (message: Message) => void = () => {};
  /** As ThreadView holds them: the reply target is the thread's, one composer per conversation. */
  function Thread({ conversationId, slack = false }: { conversationId: ConversationId; slack?: boolean }) {
    const [replyTo, setReplyTo] = useState<Message | null>(null);
    const [shown, setShown] = useState(conversationId);
    if (shown !== conversationId) {
      setShown(conversationId);
      setReplyTo(null);
    }
    reply = setReplyTo;
    const route = slack ? { platform: "slack", accountId: "acct", slack: { channel: "C1" } }
      : { platform: "imessage", accountId: null, imessage: { chatGuid: "iMessage;-;+16195550101" } };
    return createElement(Composer, {
      key: conversationId, chat: { conversationId, displayName: "Alex", route }, isGroup: false, participants: [], replyTo, editing: null,
      onClearReply: () => setReplyTo(null), onClearEditing: () => {}, onEdit: () => () => {}, onOptimistic: () => {}, onSettled: () => {}, onWithdraw: () => {},
      onSent: () => {}, onSending: () => {}, dropTargetRef: { current: null }, onDragActiveChange: () => {}, suggestions: { enabled: false },
    } as never);
  }
  let open: { unmount: () => void }[] = [];
  const mount = async (props: Parameters<typeof Thread>[0]) => {
    const container = document.createElement("div");
    const root = createRoot(container);
    open.push(root);
    const render = (next: typeof props) => act(async () => { root.render(createElement(Thread, next)); });
    await render(props);
    return {
      open: render,
      leave: () => act(async () => { root.unmount(); }),
      banner: () => container.textContent?.match(/Replying to: (Message [AB])/)?.[1] ?? null,
      staged: () => container.querySelectorAll('[aria-label="Remove attachment"]').length,
      text: () => container.querySelector("textarea")?.value,
    };
  };
  const press = (label: string) => act(async () => { controls.get(label)!.onPress!(); });
  const type = (text: string) => act(async () => { field.onChangeText!(text); });
  const choose = (message: Message) => act(async () => { reply(message); });
  const attach = async () => {
    await press("Add attachment");
    await act(async () => { sheet.find((action) => action.label === "Photo or Video Library")!.onPress(); await Bun.sleep(5); });
  };
  /** What a send that BlueBubbles never confirmed rejects with. */
  const maybeSent = () => new UnknownCommandError({ commandId: "c", clientKey: "k", status: "unknown", updatedAt: 0 } as never);
  const end = (upload: Upload, how: "done" | "fail", error?: Error) => act(async () => { upload[how](error); await Bun.sleep(0); });
  const hold = () => act(async () => { const mic = controls.get("Record voice message")!; (mic.onPressIn ?? mic.onPress)!(); });

  beforeEach(async () => {
    await act(async () => { for (const root of open) root.unmount(); });
    open = [];
    uploads = [];
    texts = [];
    toasts.length = 0;
    controls.clear();
    Object.assign(microphone, { asked: [], open: 0, recording: false });
    for (const id of [ONE, TWO]) setDraft(id, "");
  });

  for (const os of ["ios", "web"] as const) {
    test(`${os}: a reply whose photo fails to upload comes back whole, and goes out again as a reply`, async () => {
      platform = os;
      const thread = await mount({ conversationId: ONE });
      await choose(target("A"));
      await type("The blue one");
      await attach();
      await press("Send");
      expect([thread.banner(), thread.text(), thread.staged()]).toEqual([null, "", 0]);
      await end(uploads[0]!, "fail");
      expect([thread.banner(), thread.text(), thread.staged()]).toEqual(["Message A", "The blue one", 1]);
      expect(getDraft(ONE)).toBe("The blue one");
      await press("Send");
      await end(uploads[1]!, "done");
      expect(texts).toMatchObject([{ text: "The blue one", replyTo: { guid: "A" } }]);
      expect([thread.banner(), thread.text(), thread.staged(), getDraft(ONE)]).toEqual([null, "", 0, ""]);
    });

    test(`${os}: a caption whose photo fails after the thread is left is kept as that thread's draft`, async () => {
      platform = os;
      const thread = await mount({ conversationId: ONE });
      await choose(target("A"));
      await type("The blue one");
      await attach();
      await press("Send");
      await thread.open({ conversationId: TWO });
      await choose(target("B"));
      await end(uploads[0]!, "fail");
      expect(getDraft(ONE)).toBe("The blue one");
      expect([thread.banner(), thread.text(), getDraft(TWO)]).toEqual(["Message B", "", ""]);
    });

    test(`${os}: a reply that lands after the thread is left takes nothing from the next one`, async () => {
      platform = os;
      const thread = await mount({ conversationId: ONE });
      await choose(target("A"));
      await attach();
      await press("Send");
      await thread.open({ conversationId: TWO });
      await choose(target("B"));
      await end(uploads[0]!, "done");
      expect(thread.banner()).toBe("Message B");
    });

    for (const how of ["done", "fail"] as const) {
      test(`${os}: text typed and a target chosen while a photo uploads are still there when it ends (${how})`, async () => {
        platform = os;
        const thread = await mount({ conversationId: ONE });
        await choose(target("A"));
        await type("The blue one");
        await attach();
        await press("Send");
        await choose(target("B"));
        await type("And the red one");
        await end(uploads[0]!, how);
        expect([thread.banner(), thread.text(), getDraft(ONE)]).toEqual(["Message B", "And the red one", "And the red one"]);
      });
    }

    test(`${os}: a message sent while a reply's photo uploads is no reply, and leaves the target to come back`, async () => {
      platform = os;
      const thread = await mount({ conversationId: ONE });
      await choose(target("A"));
      await attach();
      await press("Send");
      await type("On my way");
      await press("Send");
      expect(texts).toMatchObject([{ text: "On my way", replyTo: null }]);
      await end(uploads[0]!, "fail");
      expect([thread.banner(), thread.staged()]).toEqual(["Message A", 1]);
    });

    test(`${os}: a second reply to the same message, sent while the first one's photo uploads, is a reply too`, async () => {
      platform = os;
      const thread = await mount({ conversationId: ONE });
      const message = target("A");
      await choose(message);
      await attach();
      await press("Send");
      await choose(message);
      expect(thread.banner()).toBe("Message A");
      await type("And one more thing");
      await press("Send");
      await end(uploads[0]!, "done");
      expect(texts).toMatchObject([{ text: "And one more thing", replyTo: { guid: "A" } }]);
      expect(thread.banner()).toBe(null);
    });

    test(`${os}: a failed reply's words come back under their own target, not one chosen since`, async () => {
      platform = os;
      const thread = await mount({ conversationId: ONE });
      await choose(target("A"));
      await type("The blue one");
      await attach();
      await press("Send");
      await choose(target("B"));
      await end(uploads[0]!, "fail");
      expect([thread.banner(), thread.text(), thread.staged()]).toEqual(["Message A", "The blue one", 1]);
    });

    test(`${os}: a reply that failed keeps its target when another was sent meanwhile, until it is taken off`, async () => {
      platform = os;
      const thread = await mount({ conversationId: ONE });
      await choose(target("A"));
      await type("The blue one");
      await attach();
      await press("Send");
      await choose(target("B"));
      await type("Yes");
      await press("Send");
      await end(uploads[0]!, "fail");
      expect([thread.banner(), thread.text(), thread.staged()]).toEqual(["Message A", "The blue one", 1]);
      await press("Clear reply");
      expect(thread.banner()).toBe(null);
    });

    test(`${os}: when two replies fail, the words that come back keep the message they answer`, async () => {
      platform = os;
      const thread = await mount({ conversationId: ONE });
      await choose(target("A"));
      await type("The blue one");
      await attach();
      await press("Send");
      await choose(target("B"));
      await attach();
      await type("The red one");
      await press("Send");
      await end(uploads[0]!, "fail");
      await end(uploads[1]!, "fail");
      expect([thread.text(), thread.banner()]).toEqual(["The blue one", "Message A"]);
    });

    for (const [slack, name] of [[false, "an iMessage"], [true, "a Slack"]] as const) {
      test(`${os}: ${name} photo that may have gone stays out of the composer, with its caption`, async () => {
        platform = os;
        const thread = await mount({ conversationId: ONE, slack });
        await type("The blue one");
        await attach();
        await press("Send");
        await end(uploads[0]!, "fail", maybeSent());
        expect([thread.text(), thread.staged(), getDraft(ONE)]).toEqual(["", 0, ""]);
        expect(toasts).toEqual(["Not sure this went through. Check the conversation before trying again."]);
      });
    }

    test(`${os}: of three photos, only the one never tried comes back`, async () => {
      platform = os;
      const thread = await mount({ conversationId: ONE });
      for (let i = 0; i < 3; i++) await attach();
      const last = `photo-${picked}.jpg`;
      await press("Send");
      await end(uploads[0]!, "done");
      await end(uploads[1]!, "fail", maybeSent());
      expect(thread.staged()).toBe(1);
      await press("Send");
      expect(uploads.at(-1)!.filename).toBe(last);
    });

    test(`${os}: three Slack photos are one message, so none comes back`, async () => {
      platform = os;
      const thread = await mount({ conversationId: ONE, slack: true });
      for (let i = 0; i < 3; i++) await attach();
      await press("Send");
      await end(uploads[0]!, "fail", maybeSent());
      expect([uploads.length, thread.staged()]).toEqual([1, 0]);
    });

    test(`${os}: a reply whose photo may have gone still brings back the words that did not`, async () => {
      platform = os;
      const thread = await mount({ conversationId: ONE });
      await choose(target("A"));
      await type("The blue one");
      await attach();
      await press("Send");
      await end(uploads[0]!, "fail", maybeSent());
      expect([thread.banner(), thread.text(), thread.staged()]).toEqual(["Message A", "The blue one", 0]);
    });

    test(`${os}: with nothing left to send, the reply's target goes too`, async () => {
      platform = os;
      const thread = await mount({ conversationId: ONE });
      await choose(target("A"));
      await attach();
      await press("Send");
      await end(uploads[0]!, "fail", maybeSent());
      expect([thread.banner(), thread.staged()]).toEqual([null, 0]);
    });

    test(`${os}: a voice message that may have gone stays out of the composer, and one that failed comes back`, async () => {
      platform = os;
      for (const [error, back] of [[maybeSent(), false], [new Error("offline"), true]] as const) {
        const thread = await mount({ conversationId: ONE });
        await hold();
        while (microphone.asked.length) await answer("grant");
        later += 5_000;
        await act(async () => {
          if (os === "web") controls.get("Send voice message")!.onPress!();
          else controls.get("Record voice message")!.onPressOut!({ nativeEvent: { locationX: 10, locationY: 10 } });
          await Bun.sleep(5);
        });
        await end(uploads.at(-1)!, "fail", error);
        expect(thread.staged()).toBe(back ? 1 : 0);
        await thread.leave();
      }
    });

    test(`${os}: a voice message records once the microphone is granted`, async () => {
      platform = os;
      await mount({ conversationId: ONE });
      await hold();
      while (microphone.asked.length) await answer("grant");
      expect(microphone.recording).toBe(true);
    });

    // The web asks twice: for permission, then for the stream it records.
    for (const granted of os === "web" ? [0, 1] : [0]) {
      test(`${os}: leaving while the microphone starts leaves it off, and says nothing (${granted} answered first)`, async () => {
        platform = os;
        const thread = await mount({ conversationId: ONE });
        await hold();
        for (let i = 0; i < granted; i++) await answer("grant");
        await thread.leave();
        while (microphone.asked.length) await answer("grant");
        expect(microphone).toEqual({ asked: [], open: 0, recording: false });
        expect(toasts).toEqual([]);
      });
    }

    test(`${os}: a microphone refused after leaving says nothing in the next conversation`, async () => {
      platform = os;
      const thread = await mount({ conversationId: ONE });
      await hold();
      await thread.leave();
      await answer("refuse");
      expect(toasts).toEqual([]);
    });
  }
}
