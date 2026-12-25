import { expect, mock, test } from "bun:test";
import type { ChatSummary, ConversationId } from "@shared/types";

/**
 * What one opened conversation costs the screen. Opening reads it, and that read reaches the list four ways: the overlay
 * on this device, Convex's instant update, the server's confirmation and the copy's own change. The Convex client, the
 * read, the copy's runtime, the comparison and the hooks are real. Counts, not times, so a busy machine changes nothing.
 */
if (process.env.COMMA_OPEN_COST_CHILD !== "1") {
  test("an open and its read, by how often each step runs", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_OPEN_COST_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (process.env.COMMA_OPEN_COST_SAY) console.log(stdout);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  }, 60_000);
} else {
  mock.module("react-native", () => ({ Platform: { OS: "web" } }));
  mock.module("@/lib/toast", () => ({ showToast: () => undefined }));
  const { JSDOM } = await import("jsdom");
  const { createElement, memo, Profiler } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const convexReact = await import("convex/react");
  const { ConvexProvider, ConvexReactClient } = convexReact;
  mock.module("convex/react", () => ({ ...convexReact, useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }) }));
  const { syncServer } = await import("@/lib/sync-server.fixture");
  type CopyLink = import("@/device-copy/link").CopyLink;
  type CopyStatus = import("@/device-copy/port").CopyStatus;
  type Answer = import("@/device-copy/port").Answer;

  const dom = new JSDOM("<div id='root'></div>", { pretendToBeVisual: true });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });

  /** How often each step ran over the whole list, and how many rows were turned into summaries. */
  const ran: Record<string, number> = {};
  const counted = <Args extends unknown[], Result>(name: string, step: (...args: Args) => Result) => (...args: Args): Result => {
    ran[name] = (ran[name] ?? 0) + 1;
    return step(...args);
  };
  const adapters = await import("@/lib/convex-adapters");
  mock.module("@/lib/convex-adapters", () => ({ ...adapters, conversationToChat: counted("summaries made", adapters.conversationToChat),
    withDrafts: counted("withDrafts", adapters.withDrafts), withTalk: counted("withTalk", adapters.withTalk), withAgents: counted("withAgents", adapters.withAgents) }));
  const states = await import("@shared/chat-state");
  const { computeCounts } = states;
  mock.module("@shared/chat-state", () => ({ ...states, computeCounts: (...args: Parameters<typeof computeCounts>) => {
    ran["rows counted"] = (ran["rows counted"] ?? 0) + args[0].length;
    return computeCounts(...args);
  } }));
  const saved = await import("@/lib/chat-snapshot");
  mock.module("@/lib/chat-snapshot", () => ({ ...saved, saveChatSnapshot: counted("saveChatSnapshot", () => undefined) }));
  mock.module("@/lib/settings", () => ({ useAgentSettings: () => ({ agentPane: true }) }));

  const COUNT = Number(process.env.COMMA_OPEN_COST_ROWS ?? 600);
  const id = (i: number) => `c-${i}` as ConversationId;
  const rows = Array.from({ length: COUNT }, (_, i) => ({
    _id: id(i), platform: "imessage", primaryChatGuid: `iMessage;-;+1555${1_000_000 + i}`, displayName: `Person ${i}`, isGroup: false, participants: [{ address: `+1555${1_000_000 + i}`, name: `Person ${i}` }],
    lastMessage: { guid: `m-${i}`, text: "hi", dateCreated: 1_000_000 - i, isFromMe: false }, unreadCount: 1, unread: { count: 1, firstAt: 1_000_000 - i }, flags: { unresponded: true, unread: true },
  }) as Record<string, unknown>);
  const read = (i: number) => {
    const { unreadCount: _count, unread: _unread, ...rest } = rows[i]!;
    rows[i] = { ...rest, flags: { unresponded: true } };
  };
  /** What only the copy has wrong. */
  const wrong = { row: "", thread: "" };
  const messagesOf = (conversationId: string) => {
    const newest = 1_000_000 - Number(conversationId.slice(2));
    return Array.from({ length: 120 }, (_, n) => ({
      _id: `${conversationId}-${n}`, _creationTime: newest - n, guid: n ? `${conversationId}-${n}` : `m-${conversationId.slice(2)}`, conversationId, chatGuid: "chat", dateCreated: newest - n, isFromMe: n % 3 === 1, text: `message ${n}`,
      service: "iMessage", error: 0, edited: false, retracted: false, isTapback: false, reactions: [], isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 1, attachments: [],
    }));
  };
  /** Three threads of one newsletter, and two people who are owed a reply. */
  const email = (i: number, from: string): Record<string, unknown> => ({
    _id: `e-${i}`, platform: "gmail", primaryChatGuid: `gmail:${i}`, displayName: from, isGroup: false, participants: [{ address: `${from}@example.com` }], subject: `Subject ${i}`,
    lastMessage: { guid: `mail-${i}`, text: "hello", dateCreated: 900 - i, isFromMe: false }, unreadCount: 1, unread: { count: 1, firstAt: 900 - i }, gmail: { bulk: from === "news" }, flags: { unresponded: true, unread: true },
  });
  let emails = ["news", "news", "news", "ann", "bob"].map((from, i) => email(i, from));
  const agents = [5, 9].map((i) => ({ _id: `a-${i}`, conversationId: id(i), title: "Venues", state: "running", model: "m", effort: "high", createdAt: 1, updatedAt: 1 }));
  const server = syncServer((name, args) => {
    if (name === "comma/queries:listConversations") {
      const { numItems, cursor } = args.paginationOpts as { numItems: number; cursor: string | null };
      const from = Number(cursor ?? 0);
      return { page: rows.slice(from, from + numItems), isDone: from + numItems >= rows.length, continueCursor: String(from + numItems) };
    }
    if (name === "comma/queries:listMessages") {
      const { numItems, cursor } = args.paginationOpts as { numItems: number; cursor: string | null };
      const all = messagesOf(String(args.conversationId)), from = Number(cursor ?? 0);
      return { page: all.slice(from, from + numItems), isDone: from + numItems >= all.length, continueCursor: String(from + numItems) };
    }
    if (name === "comma/queries:listEmailThreads") return { page: emails, isDone: true, continueCursor: "end" };
    if (name === "comma/history:messageWindow") return messagesOf(String(args.conversationId)).slice(0, 40).reverse();
    if (name === "comma/drafts:listDrafts" || /listDrafts$/.test(name)) return [3, 7].map((i) => ({ conversationId: id(i), text: "a draft", updatedAt: 1, source: "user", attachmentCount: 0 }));
    if (/listOpen$/.test(name)) return [4, 8].map((i) => ({ conversationId: id(i), count: 1, why: "call back" }));
    if (/listAgentChats$/.test(name)) return agents;
    if (/getCommand$/.test(name)) return { commandId: "cmd", clientKey: "k", status: "sent", result: { kind: "markRead", ok: true }, updatedAt: 1 };
    return null;
  }, (name, args) => {
    const of = String(args.conversationId);
    if (name === "comma/triage:markRead" && of.startsWith("c-")) read(Number(of.slice(2)));
    return "cmd";
  });
  const client = new ConvexReactClient("https://example-123.convex.cloud", { webSocketConstructor: server.Socket, unsavedChangesWarning: false, logger: false });
  mock.module("@/lib/identity", () => ({ convexClient: client }));

  /** The copy hands over rows as link.ts does: a row it already gave stays the same object. */
  const held = new Map<string, { text: string; row: unknown }>();
  let tell: ((answer: Answer) => void) | null = null;
  const status: CopyStatus = { loaded: true, filled: true, caughtUp: true };
  const link: CopyLink = {
    ask: async () => ({ value: null, complete: false }), act: async () => null, status: () => status, onStatus: () => () => undefined,
    follow: (question, onAnswer) => {
      if (question.ask === "messages") {
        const timer = setTimeout(() => onAnswer({ complete: true, value: JSON.parse(JSON.stringify({ done: false,
          rows: messagesOf(question.conversationId).slice(0, question.count).map((message, n) => n === 3 && wrong.thread === question.conversationId ? { ...message, text: "an old text" } : message) })) as unknown }), 0);
        return () => clearTimeout(timer);
      }
      if (question.ask !== "conversations") return () => undefined;
      tell = onAnswer;
      return () => { tell = null; };
    },
  };
  const copyAnswers = () => tell?.({ complete: true, value: rows.map((row) => {
    const text = JSON.stringify(wrong.row === row._id ? { ...row, displayName: "an old name" } : row);
    const known = held.get(row._id as string);
    if (known?.text === text) return known.row;
    const fresh = JSON.parse(text) as unknown;
    held.set(row._id as string, { text, row: fresh });
    return fresh;
  }) });

  const { createCopyRuntime } = await import("@/device-copy/boot");
  const { createSideBySide } = await import("@/device-copy/side-by-side");
  const { setCopyRuntimeForTests } = await import("@/lib/copy-start");
  await import("@/lib/conversation-state");
  const { ChatDirectoryProvider, useChats } = await import("./use-chats");
  const { useThread } = await import("./use-thread");
  const { TodayProvider, useToday } = await import("./use-today");
  const sideBySide = createSideBySide({ store: null, flushAfterMs: 0 });
  setCopyRuntimeForTests(createCopyRuntime(link, sideBySide));

  const drawn: string[] = [];
  let commits = 0;
  let lists = 0;
  let lastList: ChatSummary[] = [];
  let shown: ChatSummary[] = [];
  let today: Pick<ReturnType<typeof useToday>, "mail" | "regularSenders"> = { mail: [], regularSenders: new Set() };
  const names = new Set<string>();
  const drawnRows = new Set<string>();
  const Row = memo(function Row({ chat }: { chat: ChatSummary }) {
    drawn.push("row");
    drawnRows.add(chat.conversationId);
    return null;
  });
  /** Stands where the workspace and its list pane do: all they draw hangs off these, and it hands the open thread its row. */
  function Workspace({ of }: { of: ConversationId }) {
    const { chats, allChats, counts } = useChats("all", "all", false, null);
    today = useToday();
    drawn.push("workspace");
    shown = allChats;
    for (const chat of allChats) names.add(chat.displayName);
    if (allChats !== lastList) lists++;
    lastList = allChats;
    void counts;
    return [...chats.slice(0, 40).map((chat) => createElement(Row, { key: chat.conversationId, chat })),
      createElement(Thread, { key: `open ${of}`, conversationId: of, headerChat: allChats.find((chat) => chat.conversationId === of) ?? null })];
  }
  /** Stands where `ThreadView` does. */
  function Thread(props: { conversationId: ConversationId; headerChat: ChatSummary | null }) {
    return createElement(ThreadBody, useThread(props));
  }
  const ThreadBody = memo(function ThreadBody({ thread }: ReturnType<typeof useThread>) {
    texts = thread.messages.map((message) => message.text);
    drawn.push("thread");
    return null;
  });
  let texts: string[] = [];
  const root = createRoot(document.getElementById("root")!);
  const pause = () => new Promise((resolve) => setTimeout(resolve, 15));
  /** Until it is on screen, and whatever that set off has run. */
  const until = async (there: () => boolean) => { for (let look = 0; !there() && look < 300; look++) await pause(); expect(there()).toBe(true); await pause(); };
  /** Until nothing has come for five looks in a row. */
  const quiet = async () => { for (let still = 0; still < 5; still++) { await pause(); if (await server.deliver()) still = -1; } };
  const show = (of: ConversationId) => root.render(createElement(ConvexProvider, { client }, createElement(Profiler, { id: "list", onRender: () => { commits++; } },
    createElement(ChatDirectoryProvider, null, createElement(TodayProvider, null, createElement(Workspace, { of }))))));
  const start = async () => {
    show(id(20));
    await quiet();
    copyAnswers();
    await quiet();
    expect(server.asked("comma/queries:listConversations")).toBe(1 + Math.ceil((COUNT - 25) / 50));
  };
  const drew = (what: string) => drawn.filter((other) => other === what).length;
  const counts = (): Record<string, number> => ({ commits, "list changes": lists, workspace: drew("workspace"), thread: drew("thread"), rows: drew("row"), "different rows": drawnRows.size, ...ran });
  const reset = () => { commits = 0; lists = 0; drawn.length = 0; drawnRows.clear(); for (const name of Object.keys(ran)) delete ran[name]; };
  /** Fails with the steps that ran more often than they may. */
  const within = (label: string, most: Record<string, number>) => {
    const now = counts();
    if (process.env.COMMA_OPEN_COST_SAY) console.log(`[open-cost] ${label}: ${JSON.stringify(now)}`);
    expect({ label, over: Object.entries(now).filter(([step, times]) => times > (most[step] ?? 0)) }).toEqual({ label, over: [] });
  };
  const compared = () => Object.values(sideBySide.readRecord().days).reduce((sum, day) => sum + day.comparisons, 0);

  // Lower these with the code. A number that has to go up is a screen that pays for more than what changed.
  const HERE = { commits: 3, "list changes": 1, workspace: 2, thread: 2, rows: 1, "different rows": 1, "summaries made": 2, withDrafts: 1, withTalk: 1, withAgents: 1, "rows counted": 1, saveChatSnapshot: 1 };
  const IN_ALL = { ...HERE, commits: 9, "summaries made": 32 };
  const CORRECTED = { row: { ...HERE, commits: 1, workspace: 1, thread: 0 }, thread: 1 };

  test("an open and its read", async () => {
    await start();
    expect(shown).toHaveLength(COUNT);
    reset();
    show(id(2));
    await until(() => texts.length === 50 && shown[2]!.flags.unread === false);
    within("opened and read, on this device", HERE);
    const before = compared();
    await quiet();
    copyAnswers();
    await quiet();
    within("and in the server and the copy", IN_ALL);
    expect(rows[2]!.unread).toBeUndefined();
    expect(shown[2]!.flags.unread).toBe(false);
    expect(compared(), "the copy is still compared with the server").toBeGreaterThan(before);
    expect(sideBySide.isFallenBack()).toBe(false);
  });

  test("what changes in the mail reaches Today with the server's answer", async () => {
    const change = async (next: typeof emails) => {
      emails = next;
      server.push();
      await quiet();
      return { mail: today.mail.map((chat) => `${chat.displayName}${chat.flags.unread ? ", unread" : ""}`), regular: [...today.regularSenders] };
    };
    const [one, two, three, ann, bob] = emails as [typeof emails[0], typeof emails[0], typeof emails[0], typeof emails[0], typeof emails[0]];
    const regular = ["news@example.com"];
    expect(await change(emails)).toEqual({ mail: ["ann, unread", "bob, unread"], regular });
    expect(await change([email(5, "cat"), one, two, three, ann, bob]), "a new email").toEqual({ mail: ["cat, unread", "ann, unread", "bob, unread"], regular });
    const { unread: _unread, unreadCount: _count, ...rest } = ann;
    const seen = { ...rest, flags: { unresponded: true } };
    expect(await change([one, two, three, seen, bob]), "a read, and an archive").toEqual({ mail: ["ann", "bob, unread"], regular });
    expect(await change([one, two, three, { ...seen, displayName: "Ann Lee" }, bob]), "a sender's name").toEqual({ mail: ["Ann Lee", "bob, unread"], regular });
    expect(await change([one, two, bob]), "too few from one sender").toEqual({ mail: ["bob, unread"], regular: [] });
    expect(await change([one, two, bob, email(6, "bob"), email(7, "bob")]), "a sender who became a regular").toEqual({ mail: ["bob, unread", "bob, unread", "bob, unread"], regular: ["bob@example.com"] });
    const both = [email(7, "bob"), one, two, three, bob, email(6, "bob")];
    expect((await change(both)).regular).toEqual(["bob@example.com", ...regular]);
    const last = today.regularSenders;
    await change([...both].reverse());
    expect(today.regularSenders, "the same senders in another order").toBe(last);
  });

  test("an email read here is read in Today at once", async () => {
    emails = [email(0, "news"), email(1, "ann")];
    server.push();
    await quiet();
    expect(today.mail[0]!.flags.unread).toBe(true);
    const { conversationState } = await import("@/lib/conversation-state");
    void (await conversationState()).read("e-1" as ConversationId, 900);
    await pause();
    expect(today.mail[0]!.flags.unread, "before the server has answered").toBe(false);
    await quiet();
  });

  test("a row the copy has wrong is never shown", async () => {
    names.clear();
    wrong.row = id(4);
    copyAnswers();
    await quiet();
    expect(shown[4]!.displayName).toBe("Person 4");
    expect([...names]).not.toContain("an old name");
    reset();
    wrong.row = "";
    copyAnswers();
    await quiet();
    within("the copy says again what the server says", CORRECTED.row);
  });

  test("a message the copy has wrong is corrected in the draw the server's answer makes", async () => {
    wrong.thread = id(31);
    show(id(31));
    await until(() => texts.includes("an old text"));
    reset();
    await quiet();
    expect(texts).toHaveLength(50);
    expect(texts).not.toContain("an old text");
    expect(drew("thread")).toBeLessThanOrEqual(CORRECTED.thread);
  });
}
