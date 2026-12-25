import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { ConversationId, Message } from "@shared/types";
import type { CopyLink } from "@/device-copy/link";
import type { Answer, CopyStatus, Question } from "@/device-copy/port";

/**
 * Who may be marked read when the screen shows a device copy that is behind the server. `server` stands in for Convex,
 * `copy` for the device copy, and a read is as wide as the real one: it covers everything the server holds when it
 * lands, because the receipt it queues has no time: Messages marks the whole chat, Slack up to the newest message. The
 * hooks, the copy's runtime and the write are real.
 */
if (process.env.COMMA_THREAD_READS_TEST_CHILD !== "1") {
  test("a read never covers a message nobody saw", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_THREAD_READS_TEST_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  });
} else {
  const { JSDOM } = await import("jsdom");
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { getFunctionName } = await import("convex/server");
  const dom = new JSDOM("<div id='root'></div>", { pretendToBeVisual: true });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1; } });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  const A = "conv-a" as ConversationId;
  const B = "conv-b" as ConversationId;
  type Ref = Parameters<typeof getFunctionName>[0];
  interface Row { conversationId: ConversationId; guid: string; dateCreated: number; isFromMe: boolean }

  const server = {
    rows: [] as Row[],
    readAt: new Map<ConversationId, number>(),
    connected: true,
    refuses: false,
    /** Connected, but it has not answered the last question yet. */
    silent: false,
    /** Every read that reached the server, with the time it was sent for. */
    reads: [] as { conversationId: ConversationId; at: number }[],
    waiting: [] as (() => void)[],
    watchers: new Set<() => void>(),
    connection: new Set<() => void>(),
    of: (id: ConversationId) => server.rows.filter((row) => row.conversationId === id).sort((a, b) => a.dateCreated - b.dateCreated),
    unread: (id: ConversationId) => server.of(id).filter((row) => !row.isFromMe && row.dateCreated > (server.readAt.get(id) ?? 0)).map((row) => row.guid),
  };
  const client = {
    connectionState: () => ({ isWebSocketConnected: server.connected, connectionRetries: server.connected ? 0 : 1, hasEverConnected: true }),
    subscribeToConnectionState: (run: () => void) => { server.connection.add(run); return () => { server.connection.delete(run); }; },
    mutation: (ref: Ref, args: { conversationId: ConversationId; at: number }) => new Promise((resolve, reject) => {
      const land = () => {
        if (server.refuses) return reject(new Error("refused"));
        if (getFunctionName(ref) === "comma/triage:markRead") {
          server.reads.push(args);
          server.readAt.set(args.conversationId, server.of(args.conversationId).at(-1)?.dateCreated ?? 0);
        }
        resolve("command");
      };
      if (server.connected) land(); else server.waiting.push(land);
    }),
    watchQuery: (ref: Ref, args: { conversationId: ConversationId; after?: number }) => ({
      onUpdate: (run: () => void) => { server.watchers.add(run); return () => { server.watchers.delete(run); }; },
      journal: () => undefined,
      localQueryResult: () => {
        const name = getFunctionName(ref);
        if (name === "comma/outbox:getCommand") return { status: "sent", result: { kind: "markRead", ok: true } };
        if (name !== "comma/history:messageWindow" || args.after === undefined || !server.connected || server.silent) return undefined;
        return server.of(args.conversationId).filter((row) => row.dateCreated > args.after!).map(asRow);
      },
    }),
  };
  const toasts: string[] = [];
  mock.module("@/lib/toast", () => ({ showToast: (message: string) => { toasts.push(message); } }));
  mock.module("@/lib/identity", () => ({ convexClient: client }));

  const { ConvexProvider } = await import("convex/react");
  const { createCopyRuntime } = await import("@/device-copy/boot");
  const { createSideBySide } = await import("@/device-copy/side-by-side");
  const { resetCopyForTests, setCopyRuntimeForTests } = await import("@/lib/copy-start");
  const { resetCopyOverlaysForTests } = await import("@/lib/copy-overlays");
  const { markChatRead, markChatUnread } = await import("@/lib/chat-actions");
  // The first read loads this on demand, and on a busy machine that outlasts the wait after it.
  await import("@/lib/conversation-state");
  const { ChatDirectoryContext, useConversation } = await import("./use-chat-directory");
  const { useThread } = await import("./use-thread");
  const { useThreadReads } = await import("./use-thread-reads");

  const asRow = (row: Row) => ({
    ...row, _id: row.guid, _creationTime: row.dateCreated, chatGuid: "chat", text: row.guid, service: "iMessage", error: 0, edited: false, retracted: false,
    isTapback: false, reactions: [], isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 1, attachments: [],
  });
  /** The copy: what it last took from the server, and what it tells the page. */
  const copy = {
    rows: [] as Row[],
    /** The page a thread shows for a moment when it is opened again, while the list has moved on. */
    oldPage: null as Row[] | null,
    readAt: new Map<ConversationId, number>(),
    status: { loaded: true, filled: true, caughtUp: true } as CopyStatus,
    followers: new Map<string, (answer: Answer) => void>(),
    listeners: new Set<() => void>(),
    answer(question: Question): Answer {
      if (!("conversationId" in question)) return { value: [], complete: copy.status.filled };
      const id = question.conversationId as ConversationId;
      const rows = copy.rows.filter((row) => row.conversationId === id).sort((a, b) => b.dateCreated - a.dateCreated);
      if (question.ask === "messages") return { value: { rows: (copy.oldPage ?? rows).map(asRow), done: true }, complete: copy.status.filled };
      const last = rows[0];
      const unreadCount = rows.filter((row) => !row.isFromMe && row.dateCreated > (copy.readAt.get(id) ?? 0)).length;
      return { complete: copy.status.filled, value: {
        _id: id, platform: "imessage", primaryChatGuid: "chat", displayName: id, isGroup: false, hasGroupPhoto: false, groupPhotoUrl: null,
        participants: [{ address: "+15550001111", name: id }], isSpam: false,
        ...(last ? { lastMessage: { guid: last.guid, text: last.guid, dateCreated: last.dateCreated, isFromMe: last.isFromMe } } : {}),
        ...(unreadCount ? { unreadCount, flags: { unread: true } } : {}),
      } };
    },
  };
  const link: CopyLink = {
    ask: async (question) => copy.answer(question),
    act: async () => null,
    follow: (question, onAnswer) => {
      const key = JSON.stringify(question);
      copy.followers.set(key, onAnswer);
      queueMicrotask(() => onAnswer(copy.answer(question)));
      return () => { copy.followers.delete(key); };
    },
    status: () => copy.status,
    onStatus: (run) => { copy.listeners.add(run); return () => { copy.listeners.delete(run); }; },
  };
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  const tell = (status: Partial<CopyStatus>) => act(async () => {
    copy.status = { ...copy.status, ...status };
    for (const run of [...copy.listeners]) run();
  });
  const show = () => act(async () => { for (const [key, run] of [...copy.followers]) run(copy.answer(JSON.parse(key) as Question)); });
  const pull = () => { copy.rows = [...server.rows]; copy.readAt = new Map(server.readAt); };

  const drop = async () => {
    await act(async () => { server.connected = false; for (const run of [...server.connection]) run(); });
    await tell({ caughtUp: false });
  };
  /** Connected again. What waited goes out, as Convex sends it, before the copy has taken anything new. */
  const reconnect = () => act(async () => {
    server.connected = true;
    for (const land of server.waiting.splice(0)) land();
    for (const run of [...server.watchers, ...server.connection]) run();
  });
  /** The copy takes what the server holds. Its status and its rows reach the page in either order. */
  const catchUp = async (first: "rows" | "status" = "status") => {
    pull();
    if (first === "rows") await show();
    await tell({ caughtUp: true });
    await show();
    await settle();
  };
  const arrives = async (guid: string, conversationId: ConversationId, dateCreated: number, isFromMe = false) => {
    server.rows.push({ guid, conversationId, dateCreated, isFromMe });
    if (server.connected) await act(async () => { for (const run of [...server.watchers]) run(); });
  };

  let row: ReturnType<typeof useConversation>;
  let seen: string[] = [];
  function Thread({ id, previewOnly = false }: { id: ConversationId; previewOnly?: boolean }) {
    const { thread } = useThread({ conversationId: id, previewOnly });
    row = useConversation(id);
    seen = thread.messages.map((message) => message.guid);
    return null;
  }
  /** The list keeps its rows while a thread is open or not. */
  let listed: ReturnType<typeof useConversation>;
  function Listed({ id }: { id: ConversationId }) {
    listed = useConversation(id);
    return null;
  }
  let root: ReturnType<typeof createRoot>;
  const open = async (id: ConversationId | null, previewOnly = false, list = A) => {
    await act(async () => {
      root.render(createElement(ConvexProvider, { client: client as never },
        createElement(ChatDirectoryContext.Provider, { value: [] },
          createElement(Listed, { id: list }), id ? createElement(Thread, { key: id, id, previewOnly }) : null)));
    });
    await settle();
  };

  let sideBySide: ReturnType<typeof createSideBySide>;
  beforeEach(() => {
    server.rows = [
      { conversationId: A, guid: "a1", dateCreated: 1_000, isFromMe: false },
      { conversationId: B, guid: "b1", dateCreated: 1_100, isFromMe: false },
    ];
    server.readAt.clear();
    Object.assign(server, { connected: true, refuses: false, silent: false, reads: [], waiting: [] });
    toasts.length = 0;
    copy.oldPage = null;
    pull();
    copy.status = { loaded: true, filled: true, caughtUp: true };
    sideBySide = createSideBySide({ store: null, flushAfterMs: 0 });
    setCopyRuntimeForTests(createCopyRuntime(link, sideBySide));
    root = createRoot(document.getElementById("root")!);
  });
  afterEach(async () => {
    await act(async () => { root.unmount(); });
    resetCopyForTests();
    resetCopyOverlaysForTests();
  });

  test("opened offline and moved on: a message nobody saw stays unread", async () => {
    await drop();
    await arrives("a2", A, 2_000);
    await open(A);
    expect(seen).toEqual(["a1"]);
    expect(row?.flags.unread, "read on this device at once").toBe(false);
    await open(null);
    expect(listed?.flags.unread, "and still after moving on").toBe(false);
    await reconnect();
    await catchUp();
    expect(server.unread(A)).toEqual(["a1", "a2"]);
    expect(server.reads).toEqual([]);
    expect(listed?.flags.unread, "the list says so too").toBe(true);
  });

  test("opened offline and moved on, with nothing new: read once the server has said so", async () => {
    const before = Date.now();
    await drop();
    await open(A);
    await open(null);
    expect(server.reads).toEqual([]);
    await reconnect();
    expect(server.unread(A)).toEqual([]);
    expect(server.reads).toHaveLength(1);
    expect(copy.status.caughtUp, "the copy has not heard of it yet").toBe(false);
    expect(listed?.flags.unread, "and shows it as read all the same").toBe(false);
    // Convex clears the count only for a read at or after the conversation's last event, which may be later than a1.
    expect(server.reads[0]!.at).toBeGreaterThanOrEqual(before);
    // The copy hears of the read as it hears of everything else.
    await catchUp();
    expect(listed?.flags.unread).toBe(false);
  });

  for (const first of ["rows", "status"] as const) {
    test(`opened offline and stayed: the message that arrives with the catch-up is read on screen, ${first} first`, async () => {
      await drop();
      await arrives("a2", A, 2_000);
      await open(A);
      await reconnect();
      expect(server.unread(A), "not before it is on screen").toEqual(["a1", "a2"]);
      await catchUp(first);
      expect(seen).toEqual(["a1", "a2"]);
      expect(server.unread(A)).toEqual([]);
      expect(server.reads.length).toBe(1);
    });
  }

  test("opened during the catch-up, whose rows land with the thread's first page: read on screen", async () => {
    await drop();
    await open(A);
    await arrives("a2", A, 2_000);
    await reconnect();
    await open(null);
    pull();
    await open(A);
    expect(seen).toEqual(["a1", "a2"]);
    await catchUp();
    expect(server.unread(A)).toEqual([]);
  });

  test("two conversations opened while behind: only the one with something unseen stays unread", async () => {
    await drop();
    await arrives("a2", A, 2_000);
    await open(A);
    await open(B);
    await open(null);
    await reconnect();
    await catchUp();
    expect(server.unread(A)).toEqual(["a1", "a2"]);
    expect(server.unread(B)).toEqual([]);
  });

  test("a second message arrives during the catch-up: unread if nobody saw it, read if the thread is open", async () => {
    await drop();
    await open(A);
    await open(B);
    await reconnect();
    await arrives("b2", B, 2_000);
    pull();
    await show();
    await settle();
    expect(seen, "on screen, while the copy is still behind").toEqual(["b1", "b2"]);
    expect([server.unread(A), server.unread(B)]).toEqual([[], []]);
    await arrives("a2", A, 2_100);
    await arrives("b3", B, 2_200);
    await catchUp();
    expect(seen).toEqual(["b1", "b2", "b3"]);
    expect(server.unread(B)).toEqual([]);
    expect(server.unread(A), "nobody saw this one").toEqual(["a2"]);
  });

  test("connected to a copy that never catches up: what was on screen is read, and what was not stays unread", async () => {
    await drop();
    await arrives("a2", A, 2_000);
    await open(A);
    await open(B);
    await open(null);
    await reconnect();
    await settle();
    expect(copy.status.caughtUp).toBe(false);
    expect(server.unread(B)).toEqual([]);
    expect(server.unread(A), "a2 was never shown").toEqual(["a1", "a2"]);
  });

  test("a read waits for as long as the server has not said whether something came in", async () => {
    await drop();
    await open(A);
    await open(null);
    server.silent = true;
    await arrives("a2", A, 2_000);
    await reconnect();
    await settle();
    expect(server.reads).toEqual([]);
    server.silent = false;
    await act(async () => { for (const run of [...server.watchers]) run(); });
    await settle();
    expect(server.reads).toEqual([]);
    expect(server.unread(A)).toEqual(["a1", "a2"]);
  });

  test("a preview reads nothing, not even for a conversation opened before", async () => {
    await drop();
    await arrives("a2", A, 2_000);
    await open(A);
    await open(null);
    await open(A, true);
    await reconnect();
    await catchUp();
    expect(seen).toEqual(["a1", "a2"]);
    expect(server.unread(A)).toEqual(["a1", "a2"]);
  });

  test("a read the server refuses shows as unread again", async () => {
    await drop();
    await open(A);
    await open(null);
    expect(listed?.flags.unread).toBe(false);
    server.refuses = true;
    await reconnect();
    await catchUp();
    expect(server.reads).toEqual([]);
    expect(listed?.flags.unread).toBe(true);
  });

  test("Mark as read in the list covers the message its row showed", async () => {
    await open(null);
    await drop();
    await arrives("a2", A, 2_000);
    await act(async () => { markChatRead(listed!); });
    await settle();
    expect(listed?.flags.unread).toBe(false);
    await reconnect();
    await catchUp();
    expect(server.unread(A)).toEqual(["a1", "a2"]);
    expect(toasts).toEqual([]);
  });

  test("Mark as unread takes back a read that is still waiting", async () => {
    await drop();
    await open(A);
    await open(null);
    await act(async () => { markChatUnread(listed!); });
    await settle();
    await reconnect();
    await catchUp();
    expect(server.reads).toEqual([]);
  });

  test("the page knows the connection is gone before the copy says so", async () => {
    await act(async () => { server.connected = false; });
    await arrives("a2", A, 2_000);
    await open(A);
    await open(null);
    await tell({ caughtUp: false });
    await reconnect();
    await catchUp();
    expect(server.unread(A)).toEqual(["a1", "a2"]);
  });

  test("the browser says the network is gone while the socket still looks alive", async () => {
    const online = Object.getOwnPropertyDescriptor(navigator, "onLine");
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    try {
      await open(A);
      expect(server.reads).toEqual([]);
      await arrives("a2", A, 2_000);
      await open(null);
    } finally {
      if (online) Object.defineProperty(navigator, "onLine", online); else Reflect.deleteProperty(navigator, "onLine");
    }
    await drop();
    await reconnect();
    await catchUp();
    expect(server.unread(A)).toEqual(["a1", "a2"]);
  });

  test("the browser says the network is back and the socket never closed: the held read still goes out", async () => {
    const online = Object.getOwnPropertyDescriptor(navigator, "onLine");
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    try {
      await open(A);
      await open(null);
      await act(async () => { for (const run of [...server.watchers]) run(); });
      expect(server.reads).toEqual([]);
    } finally {
      if (online) Object.defineProperty(navigator, "onLine", online); else Reflect.deleteProperty(navigator, "onLine");
    }
    await act(async () => { window.dispatchEvent(new dom.window.Event("online")); });
    expect(server.unread(A)).toEqual([]);
  });

  test("opened online at launch before the copy has loaded, then moved on: its old rows read nothing newer", async () => {
    copy.status = { loaded: false, filled: false, caughtUp: false };
    setCopyRuntimeForTests(createCopyRuntime({
      ...link,
      // Messages wait for the copy to load; the list has its rows from the last launch.
      follow: (question, onAnswer) => {
        if (question.ask !== "messages") return link.follow(question, (answer) => onAnswer({ ...answer, complete: true }));
        copy.followers.set(JSON.stringify(question), onAnswer);
        return () => { copy.followers.delete(JSON.stringify(question)); };
      },
    }, sideBySide));
    await arrives("a2", A, 2_000);
    await open(A);
    expect(seen).toEqual([]);
    expect(server.reads, "nothing is on screen yet").toEqual([]);
    await tell({ loaded: true, filled: true });
    await show();
    await settle();
    expect(seen).toEqual(["a1"]);
    await open(null);
    await catchUp();
    expect(server.unread(A)).toEqual(["a1", "a2"]);
  });

  test("a held read counts no difference between the copy and the server", async () => {
    await drop();
    await open(A);
    await open(null);
    await reconnect();
    await catchUp();
    expect(Object.values(sideBySide.readRecord().days).reduce((sum, day) => sum + day.shortDiffs + day.longDiffs, 0)).toBe(0);
  });

  for (const [name, prepare] of [
    ["caught up", () => undefined],
    ["without a copy", () => setCopyRuntimeForTests(null)],
    ["while the copy first fills", () => { copy.status = { loaded: true, filled: false, caughtUp: false }; }],
  ] as const) {
    test(`online, ${name}: read at once, up to now, and again for each arrival`, async () => {
      prepare();
      const before = Date.now();
      const { conversationState } = await import("@/lib/conversation-state");
      const state = await conversationState();
      void state.read(A, 1_000);
      expect(server.reads, "sent in the same tick").toHaveLength(1);
      expect(server.reads[0]!.conversationId).toBe(A);
      expect(server.reads[0]!.at).toBeGreaterThanOrEqual(before);
      if (name !== "caught up") return;
      server.reads = [];
      await open(A);
      expect(server.reads).toHaveLength(1);
      await arrives("a2", A, Date.now() + 1_000);
      pull();
      await show();
      await settle();
      expect(server.reads).toHaveLength(2);
    });
  }

  /** A message lands in the open thread, from the server and through the copy. */
  const lands = async (guid: string, dateCreated: number) => {
    await arrives(guid, A, dateCreated);
    pull();
    await show();
    await settle();
  };

  test("a message sent before the thread was opened that lands after it is read on screen", async () => {
    await open(A);
    expect(server.reads).toHaveLength(1);
    await lands("a2", 2_000);
    expect(seen).toEqual(["a1", "a2"]);
    expect(server.unread(A)).toEqual([]);
    await show();
    await settle();
    expect(server.reads, "once for the opening and once for a2").toHaveLength(2);
  });

  test("two quick texts, the second sent before the first was read: both are read on screen", async () => {
    const realNow = Date.now;
    const at = (now: number) => { Date.now = () => now; };
    try {
      at(10_000);
      await open(A);
      at(13_000);
      await lands("a2", 11_000);
      expect(server.reads).toHaveLength(2);
      at(14_000);
      await lands("a3", 12_000);
      expect(seen).toEqual(["a1", "a2", "a3"]);
      expect(server.unread(A)).toEqual([]);
      expect(server.reads).toHaveLength(3);
    } finally {
      Date.now = realNow;
    }
  });

  test("a thread opened again on its old page is read once, though the rest fills in after", async () => {
    copy.oldPage = [...server.of(A)];
    await arrives("a2", A, 2_000);
    pull();
    await open(A);
    expect(seen).toEqual(["a1"]);
    expect(server.reads).toHaveLength(1);
    copy.oldPage = null;
    await show();
    await settle();
    expect(seen).toEqual(["a1", "a2"]);
    expect(server.unread(A)).toEqual([]);
    expect(server.reads).toHaveLength(1);
  });

  test("a preview reads nothing that lands in it", async () => {
    await open(A, true);
    await lands("a2", 2_000);
    expect(seen).toEqual(["a1", "a2"]);
    expect(server.reads).toEqual([]);
  });

  test("a thread that opens empty and fills in pieces is read once, and again for what lands after", async () => {
    const message = (guid: string, dateCreated: number, isFromMe = false) => ({ guid, dateCreated, isFromMe, isGroupEvent: false, retracted: false }) as Message;
    function Filling({ messages }: { messages: readonly Message[] }) {
      useThreadReads({ conversationId: A, exists: true, listed: null, messages, newestMessages: [], previewOnly: false });
      return null;
    }
    const fill = async (...messages: Message[]) => {
      await act(async () => { root.render(createElement(ConvexProvider, { client: client as never }, createElement(Filling, { messages }))); });
      await settle();
    };
    const mine = message("mine", 3_000, true);
    await fill();
    expect(server.reads).toHaveLength(1);
    await fill(mine);
    await fill(message("a1", 1_000), mine);
    expect(server.reads, "an older page is not an arrival").toHaveLength(1);
    await fill(message("a1", 1_000), mine, message("a2", 4_000));
    expect(server.reads).toHaveLength(2);
  });

  test("a thread opened again shows its old page first: one read covers what the list already had, and the next arrival gets its own", async () => {
    const message = (guid: string, dateCreated: number) => ({ guid, dateCreated, isFromMe: false, isGroupEvent: false, retracted: false }) as Message;
    function Again({ messages, listed }: { messages: readonly Message[]; listed: Message }) {
      useThreadReads({ conversationId: A, exists: true, listed, messages, newestMessages: [], previewOnly: false });
      return null;
    }
    const shows = async (listed: Message, ...messages: Message[]) => {
      await act(async () => { root.render(createElement(ConvexProvider, { client: client as never }, createElement(Again, { messages, listed }))); });
      await settle();
    };
    const [old, missed, late] = [message("a1", 1_000), message("a2", 2_000), message("a3", 3_000)];
    await shows(missed, old);
    await shows(missed, old, missed);
    expect(server.reads, "the opening's read covered a2 as well").toHaveLength(1);
    await shows(late, old, missed);
    expect(server.reads, "a3 is not on screen yet").toHaveLength(1);
    await shows(late, old, missed, late);
    expect(server.reads).toHaveLength(2);
  });

  test("after a fall back to the server's own answers, offline too, a read is sent as before", async () => {
    sideBySide.plantDifference("*");
    const now = Date.now();
    const realNow = Date.now;
    try {
      sideBySide.compare({ key: "x", copyValue: 1, liveValue: 2, ready: true });
      Date.now = () => now + 60_000;
      sideBySide.compare({ key: "x", copyValue: 1, liveValue: 2, ready: true });
    } finally {
      Date.now = realNow;
    }
    expect(sideBySide.isFallenBack()).toBe(true);
    await drop();
    const { conversationState } = await import("@/lib/conversation-state");
    void (await conversationState()).read(A, 1_000);
    expect(server.waiting).toHaveLength(1);
  });
}
