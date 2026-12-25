import { afterEach, expect, mock, test } from "bun:test";
import type { ConversationId } from "@shared/types";
import type { CopyLink } from "@/device-copy/link";
import type { Answer, CopyStatus, Question } from "@/device-copy/port";

/** The conversation list over a device copy: whose rows it shows, and when it says that it is offline. */
if (process.env.COMMA_CHATS_COPY_CHILD !== "1") {
  test("the list over a device copy", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir,
      env: { ...process.env, COMMA_CHATS_COPY_CHILD: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  });
} else {
  const { JSDOM } = await import("jsdom");
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { getFunctionName } = await import("convex/server");
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost/" });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  mock.module("react-native", () => ({ Platform: { OS: "web" } }));
  mock.module("@/lib/settings", () => ({ useAgentSettings: () => ({ agentPane: false }) }));

  const { ConvexProvider } = await import("convex/react");
  const { createCopyRuntime } = await import("@/device-copy/boot");
  const { createSideBySide } = await import("@/device-copy/side-by-side");
  const { resetCopyForTests, setCopyRuntimeForTests } = await import("@/lib/copy-start");
  // The bar gives a start three seconds. Here a second passes in ten milliseconds.
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((run: () => void, ms = 0, ...args: []) => realTimeout(run, ms >= 1_000 ? ms / 100 : ms, ...args)) as typeof setTimeout;
  const seconds = (count: number) => act(async () => { await new Promise((resolve) => realTimeout(resolve, count * 10)); });
  const { resetSignInForTests, signIn } = await import("@/lib/sign-in");
  const { useChats, useConvexChats } = await import("./use-chats");
  const { ChatDirectoryContext } = await import("./use-chat-directory");
  const { useMessages } = await import("./use-messages");

  const LIST: Question = { ask: "conversations" };
  const rows = (text: string) => [{
    _id: "c1" as ConversationId, platform: "imessage", primaryChatGuid: "chat", displayName: "c1", isGroup: false, hasGroupPhoto: false, groupPhotoUrl: null, participants: [], isSpam: false,
    lastMessage: { guid: "m1", text, dateCreated: 1, isFromMe: false, senderName: null, hasAttachments: false }, unreadCount: 0,
  }];

  const message = (text: string) => ({
    _id: text, _creationTime: 1, guid: text, conversationId: "c1", chatGuid: "chat", dateCreated: 1, isFromMe: false, text, service: "iMessage", error: 0, edited: false, retracted: false,
    isTapback: false, reactions: [], isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 1, attachments: [],
  });

  function fakeCopy(status: CopyStatus, answer: Answer) {
    const listeners = new Set<() => void>();
    const followers = new Set<(answer: Answer) => void>();
    const link: CopyLink = {
      ask: async () => answer,
      act: async () => null,
      follow: (question, onAnswer) => {
        if (question.ask === "messages" || question.ask === "conversation") {
          const value = question.ask === "messages" ? { rows: [message("from yesterday")], done: true } : rows("from yesterday")[0];
          queueMicrotask(() => onAnswer({ value, complete: true }));
          return () => undefined;
        }
        followers.add(onAnswer);
        queueMicrotask(() => { if (followers.has(onAnswer)) onAnswer(answer); });
        return () => { followers.delete(onAnswer); };
      },
      status: () => status,
      onStatus: (run) => { listeners.add(run); return () => { listeners.delete(run); }; },
    };
    return {
      link,
      says: (next: Answer) => act(async () => { answer = next; for (const run of [...followers]) run(next); }),
      tell: (next: CopyStatus) => act(async () => { status = next; for (const run of [...listeners]) run(); }),
    };
  }

  type Connection = { isWebSocketConnected: boolean; connectionRetries: number; hasEverConnected: boolean };
  function fakeConvex(connection: Connection, list: () => unknown, messages: () => unknown = () => undefined) {
    const watching = new Set<(state: Connection) => void>();
    const queries = new Set<() => void>();
    const client = {
      watchQuery: (ref: Parameters<typeof getFunctionName>[0]) => ({
        onUpdate: (run: () => void) => { queries.add(run); return () => { queries.delete(run); }; },
        localQueryResult: () => getFunctionName(ref) === "comma/queries:listConversations" ? list() : getFunctionName(ref) === "comma/queries:listMessages" ? messages() : undefined,
        journal: () => undefined,
      }),
      connectionState: () => connection,
      subscribeToConnectionState: (run: (state: Connection) => void) => { watching.add(run); return () => { watching.delete(run); }; },
    };
    return { client, answers: () => act(async () => { for (const run of [...queries]) run(); }), connection: (next: Partial<Connection>) => act(async () => { connection = { ...connection, ...next }; for (const run of [...watching]) run(connection); }) };
  }

  let shown: (string | undefined)[] = [];
  let error: string | null = null;
  /** Every value the bar has gone through. */
  let said: (string | null)[] = [];
  function List() {
    shown = (useConvexChats().chats ?? []).map((chat) => chat.lastMessage?.text);
    const next = useChats("all", "all").error;
    if (next !== error) said.push(next);
    error = next;
    return null;
  }
  let thread: string[] = [];
  function Thread() {
    thread = useMessages("c1" as ConversationId, null).messages.map(({ text }) => text);
    return null;
  }
  let root: ReturnType<typeof createRoot>;
  const open = async (client: unknown, withThread = false) => {
    root = createRoot(document.getElementById("root")!);
    await act(async () => {
      root.render(createElement(ConvexProvider, { client: client as never },
        createElement(ChatDirectoryContext.Provider, { value: [] }, createElement(List), withThread ? createElement(Thread) : null)));
    });
  };
  const online = Object.getOwnPropertyDescriptor(navigator, "onLine");
  const setOnline = (value: boolean) => Object.defineProperty(navigator, "onLine", { configurable: true, value });
  afterEach(async () => {
    await act(async () => { root.unmount(); });
    resetCopyForTests();
    resetSignInForTests();
    if (online) Object.defineProperty(navigator, "onLine", online); else Reflect.deleteProperty(navigator, "onLine");
  });

  const caughtUp: CopyStatus = { loaded: true, filled: true, caughtUp: true };
  const behind: CopyStatus = { loaded: true, filled: true, caughtUp: false };
  const connected: Connection = { isWebSocketConnected: true, connectionRetries: 0, hasEverConnected: true };
  const never: Connection = { isWebSocketConnected: false, connectionRetries: 0, hasEverConnected: false };

  test("back online, the server's list is shown as soon as it is there, not once the copy has caught up", async () => {
    setOnline(true);
    const copy = fakeCopy(behind, { value: rows("as it was"), complete: true });
    setCopyRuntimeForTests(createCopyRuntime(copy.link, createSideBySide({ store: null, flushAfterMs: 0 }), () => true));
    await open(fakeConvex(connected, () => ({ page: rows("as it is"), isDone: true, continueCursor: "" })).client);
    expect(shown).toEqual(["as it is"]);
    expect(error).toBeNull();
  });

  test("started without a network, the list comes from the copy and says that it is offline", async () => {
    setOnline(false);
    setCopyRuntimeForTests(createCopyRuntime(fakeCopy(behind, { value: rows("from yesterday"), complete: true }).link, null));
    await open(fakeConvex(never, () => undefined).client);
    expect(shown).toEqual(["from yesterday"]);
    expect(error).toBe("offline");
  });

  test("started on Wi-Fi that reaches nothing, it says so once a first try to connect has failed", async () => {
    setOnline(true);
    setCopyRuntimeForTests(createCopyRuntime(fakeCopy(behind, { value: rows("from yesterday"), complete: true }).link, null));
    const convex = fakeConvex(never, () => undefined);
    await open(convex.client);
    expect(error, "a start that is only connecting shows no bar").toBeNull();
    await convex.connection({ connectionRetries: 1 });
    expect(shown).toEqual(["from yesterday"]);
    expect(error).toBe("offline");
    await convex.connection(connected);
    expect(error).toBeNull();
  });

  test("connected, but the server takes long to answer: the copy's list stays, and says that it is not current", async () => {
    setOnline(true);
    const copy = fakeCopy(behind, { value: rows("from yesterday"), complete: true });
    setCopyRuntimeForTests(createCopyRuntime(copy.link, createSideBySide({ store: null, flushAfterMs: 0 }), () => true));
    let answered = false;
    const convex = fakeConvex(connected, () => answered ? { page: rows("from today"), isDone: true, continueCursor: "" } : undefined);
    await open(convex.client);
    expect({ shown, error }, "a start that is only a moment old").toEqual({ shown: ["from yesterday"], error: null });
    await seconds(30);
    expect({ shown, error }).toEqual({ shown: ["from yesterday"], error: "behind" });
    answered = true;
    await convex.answers();
    expect({ shown, error }, "though the copy is still behind").toEqual({ shown: ["from today"], error: null });
  });

  test("an old copy says that it is catching up only while connected, and goes over to offline and back without a gap", async () => {
    setOnline(true);
    const copy = fakeCopy(behind, { value: rows("from yesterday"), complete: true });
    setCopyRuntimeForTests(createCopyRuntime(copy.link, null, () => true));
    const convex = fakeConvex(connected, () => undefined);
    await open(convex.client);
    await seconds(30);
    said = [];
    await convex.connection({ isWebSocketConnected: false, connectionRetries: 1 });
    await convex.connection({ isWebSocketConnected: true });
    await convex.connection(connected);
    await convex.connection({ isWebSocketConnected: false, connectionRetries: 1, hasEverConnected: true });
    await copy.tell(caughtUp);
    await convex.connection(connected);
    expect(said).toEqual(["offline", "behind", "offline", null]);
  });

  test("a start that is not connected yet and shows an old copy is offline, not catching up", async () => {
    setOnline(true);
    setCopyRuntimeForTests(createCopyRuntime(fakeCopy(behind, { value: rows("from yesterday"), complete: true }).link, null));
    await open(fakeConvex(never, () => undefined).client);
    expect(error).toBeNull();
    await seconds(30);
    expect(error).toBe("offline");
  });

  test("a start that is answered in time never shows the bar", async () => {
    setOnline(true);
    const copy = fakeCopy(behind, { value: rows("from yesterday"), complete: true });
    setCopyRuntimeForTests(createCopyRuntime(copy.link, createSideBySide({ store: null, flushAfterMs: 0 }), () => true));
    await open(fakeConvex(connected, () => undefined).client);
    await seconds(1);
    await copy.tell(caughtUp);
    await seconds(10);
    expect({ shown, error }).toEqual({ shown: ["from yesterday"], error: null });
  });

  test("the list is the server's and the open thread still an old copy's: the bar stays until the thread is answered too", async () => {
    setOnline(true);
    const copy = fakeCopy(behind, { value: rows("from yesterday"), complete: true });
    setCopyRuntimeForTests(createCopyRuntime(copy.link, createSideBySide({ store: null, flushAfterMs: 0 }), () => true));
    let answered = false;
    const convex = fakeConvex(connected, () => ({ page: rows("from today"), isDone: true, continueCursor: "" }),
      () => answered ? { page: [message("from today")], isDone: true, continueCursor: "" } : undefined);
    await open(convex.client, true);
    await seconds(30);
    expect({ shown, thread, error }).toEqual({ shown: ["from today"], thread: ["from yesterday"], error: "behind" });
    answered = true;
    await convex.answers();
    expect({ shown, thread, error }).toEqual({ shown: ["from today"], thread: ["from today"], error: null });
  });

  test("it says so as soon as neither the Mini nor Convex could be asked for a sign-in, though no connection has failed", async () => {
    setOnline(true);
    setCopyRuntimeForTests(createCopyRuntime(fakeCopy(behind, { value: rows("from yesterday"), complete: true }).link, null));
    await open(fakeConvex(never, () => undefined).client);
    expect(error).toBeNull();
    await act(async () => { signIn.set("unreachable"); });
    expect(error).toBe("offline");
    await act(async () => { signIn.set("answered"); });
    expect(error).toBeNull();
  });

  test("raising the copy version brings back a Mac that fell back over its list", async () => {
    setOnline(true);
    let now = 0;
    let timers: { at: number; run: () => void }[] = [];
    const after = (ms: number, run: () => void) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => { timers = timers.filter((other) => other !== timer); };
    };
    const pass = (ms: number) => act(async () => {
      now += ms;
      for (const timer of timers.filter(({ at }) => at <= now)) {
        timers = timers.filter((other) => other !== timer);
        timer.run();
      }
    });
    const copy = fakeCopy(caughtUp, { value: rows("wrong"), complete: true });
    const sideBySide = createSideBySide({ store: null, flushAfterMs: 0, now: () => now, after, views: "page" });
    sideBySide.setServer({ views: "page", version: 1 });
    setCopyRuntimeForTests(createCopyRuntime(copy.link, sideBySide, () => true));
    await open(fakeConvex(connected, () => ({ page: rows("right"), isDone: true, continueCursor: "" })).client);
    await pass(11_000);
    expect(sideBySide.isFallenBack()).toBe(true);

    // The copy answers from what it has while it asks the server again. Then it starts over, and a real fill takes most of a minute.
    await act(async () => { sideBySide.setServer({ views: "page", version: 2 }); });
    expect(sideBySide.isFallenBack()).toBe(false);
    await copy.tell(behind);
    await copy.says({ value: [], complete: false });
    await copy.tell({ loaded: true, filled: false, caughtUp: false });
    await pass(40_000);
    await copy.says({ value: rows("right"), complete: true });
    await copy.tell(caughtUp);
    expect(sideBySide.isFallenBack()).toBe(false);
    expect(sideBySide.readRecord().fallenBackVersion).toBeUndefined();
    expect(shown).toEqual(["right"]);
  });
}
