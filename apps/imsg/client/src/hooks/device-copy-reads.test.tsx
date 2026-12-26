import { afterEach, describe, expect, test } from "bun:test";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference, type FunctionReturnType } from "convex/server";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { ConversationId } from "@shared/types";
import { createCopyRuntime } from "@/device-copy/boot";
import type { CopyLink } from "@/device-copy/link";
import type { Answer, CopyStatus, Question } from "@/device-copy/port";
import { createSideBySide, LONG_DIFF_MS } from "@/device-copy/side-by-side";
import { resetCopyForTests, setCopyRuntimeForTests } from "@/lib/copy-start";
import type { messageWindow, MessageWindowArgs } from "@/lib/history-api";
import { markOpenStart, openTimings } from "@/lib/open-timing";
import { ChatDirectoryContext, useConversation } from "./use-chat-directory";
import { useMessageWindow } from "./use-message-window";
import { useMessages } from "./use-messages";

type Rows = FunctionReturnType<typeof messageWindow>;

function makeRow(date: number, guid = `m-${date}`, text = guid): Rows[number] {
  return {
    _id: guid as Rows[number]["_id"],
    _creationTime: date,
    guid,
    conversationId: "conv-1" as Rows[number]["conversationId"],
    chatGuid: "iMessage;-;+15550001111",
    dateCreated: date,
    isFromMe: false,
    text,
    service: "iMessage",
    error: 0,
    edited: false,
    retracted: false,
    isTapback: false,
    reactions: [],
    isGroupEvent: false,
    mentions: [],
    attachmentGuids: [],
    sourceVersion: 1,
    attachments: [],
  };
}

function makeConv(id: string, displayName: string) {
  return {
    _id: id,
    platform: "imessage",
    primaryChatGuid: "iMessage;-;+15550001111",
    displayName,
    isGroup: false,
    hasGroupPhoto: false,
    groupPhotoUrl: null,
    participants: [{ address: "+15550001111", name: displayName }],
    isSpam: false,
    lastMessage: { guid: "m-1", text: "hi", dateCreated: 1000, isFromMe: false },
    unreadCount: 0,
    flags: { unresponded: false, waiting: false, unread: false, mutedUnresponded: false, pinned: false },
  };
}

function fakeClock(start = Date.UTC(2026, 11, 23, 18, 0, 0)) {
  let time = start;
  const timers = new Map<number, { at: number; run: () => void }>();
  let nextId = 1;
  return {
    now: () => time,
    after: (ms: number, run: () => void) => {
      const id = nextId++;
      timers.set(id, { at: time + ms, run });
      return () => { timers.delete(id); };
    },
    advance(ms: number) {
      time += ms;
      for (const [id, entry] of [...timers]) {
        if (entry.at <= time) {
          timers.delete(id);
          entry.run();
        }
      }
    },
  };
}

function makeFakeCopy(initialStatus: CopyStatus = { loaded: true, filled: true, caughtUp: true }) {
  let status = initialStatus;
  const statusListeners = new Set<() => void>();
  const followers = new Map<string, (answer: Answer) => void>();
  const answers = new Map<string, Answer>();
  const asked: Question[] = [];
  const followed: Question[] = [];

  const link: CopyLink = {
    ask: async (question) => {
      asked.push(question);
      return answers.get(JSON.stringify(question)) ?? { value: [], complete: false };
    },
    act: async () => null,
    follow: (question, onAnswer) => {
      const key = JSON.stringify(question);
      followed.push(question);
      followers.set(key, onAnswer);
      const existing = answers.get(key);
      if (existing) queueMicrotask(() => { if (followers.get(key) === onAnswer) onAnswer(existing); });
      return () => { followers.delete(key); };
    },
    status: () => status,
    onStatus: (run) => {
      statusListeners.add(run);
      return () => { statusListeners.delete(run); };
    },
  };

  return {
    link,
    asked,
    followed,
    setAnswer(question: Question, answer: Answer) {
      const key = JSON.stringify(question);
      answers.set(key, answer);
      followers.get(key)?.(answer);
    },
    setStatus(next: CopyStatus) {
      status = next;
      for (const listener of statusListeners) listener();
    },
  };
}

function withDom<T>(fn: (rootEl: HTMLElement) => Promise<T>): Promise<T> {
  const dom = new JSDOM("<div id='root'></div>");
  const globals = {
    window: globalThis.window,
    document: globalThis.document,
    requestAnimationFrame: globalThis.requestAnimationFrame,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1; },
  });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  return fn(globalThis.document.getElementById("root")!).finally(() => {
    Object.assign(globalThis, globals);
    dom.window.close();
  });
}

afterEach(() => {
  resetCopyForTests();
});

describe("hooks reading from device copy", () => {
  test("useConversation reads from copy offline, corrects on mismatch, and trips 10 s automatic fallback", async () => {
    await withDom(async (rootEl) => {
      const clock = fakeClock();
      const sbs = createSideBySide({ store: null, now: clock.now, after: clock.after, flushAfterMs: 0 });
      const copy = makeFakeCopy({ loaded: true, filled: true, caughtUp: true });
      const convId = "conv-1" as ConversationId;
      const q: Question = { ask: "conversation", conversationId: convId };
      copy.setAnswer(q, { value: makeConv(convId, "From Copy"), complete: true });
      setCopyRuntimeForTests(createCopyRuntime(copy.link, sbs));

      let liveConv: unknown = undefined;
      const liveListeners = new Set<() => void>();
      const client = {
        watchQuery: (_ref: FunctionReference<"query">) => ({
          onUpdate: (cb: () => void) => { liveListeners.add(cb); return () => { liveListeners.delete(cb); }; },
          localQueryResult: () => liveConv,
          journal: () => undefined,
        }),
      } as unknown as ConvexReactClient;

      let seen: ReturnType<typeof useConversation>;
      function Probe() {
        seen = useConversation(convId);
        return null;
      }

      const root = createRoot(rootEl);
      try {
        // Offline / live not yet loaded: answers immediately from device copy.
        await act(async () => {
          root.render(createElement(ConvexProvider, { client },
            createElement(ChatDirectoryContext.Provider, { value: [] }, createElement(Probe))));
        });
        expect(seen?.displayName).toBe("From Copy");

        // Live arrives with a different displayName: screen immediately corrects to live.
        liveConv = makeConv(convId, "From Server");
        await act(async () => { for (const cb of liveListeners) cb(); });
        expect(seen?.displayName).toBe("From Server");
        expect(sbs.isFallenBack()).toBe(false);

        // Diff persists > 10 s: automatic fallback trips so copy is bypassed.
        await act(async () => { clock.advance(LONG_DIFF_MS + 100); });
        expect(sbs.isFallenBack()).toBe(true);
        expect(seen?.displayName).toBe("From Server");
      } finally {
        await act(async () => { root.unmount(); });
      }
    });
  });

  test("useMessages renders complete copy answer immediately, marks open rendered, grows count on loadOlder, and corrects on mismatch", async () => {
    await withDom(async (rootEl) => {
      const clock = fakeClock();
      const sbs = createSideBySide({ store: null, now: clock.now, after: clock.after, flushAfterMs: 0 });
      const copy = makeFakeCopy({ loaded: true, filled: true, caughtUp: true });
      const convId = "conv-1" as ConversationId;
      const q50: Question = { ask: "messages", conversationId: convId, count: 50 };
      const q100: Question = { ask: "messages", conversationId: convId, count: 100 };
      const copyRows50 = [makeRow(200, "m-2", "Copy msg 2"), makeRow(100, "m-1", "Copy msg 1")];
      copy.setAnswer({ ask: "conversation", conversationId: convId }, { value: makeConv(convId, "Alex"), complete: true });
      copy.setAnswer(q50, { value: { rows: copyRows50, done: false }, complete: true });
      copy.setAnswer(q100, { value: { rows: [...copyRows50, makeRow(50, "m-0", "Older msg")], done: true }, complete: true });
      setCopyRuntimeForTests(createCopyRuntime(copy.link, sbs));

      let livePage: { page: Rows; isDone: boolean; continueCursor: string } | undefined = undefined;
      const liveListeners = new Set<() => void>();
      const client = {
        watchQuery: (ref: FunctionReference<"query">) => ({
          onUpdate: (cb: () => void) => { liveListeners.add(cb); return () => { liveListeners.delete(cb); }; },
          localQueryResult: () => {
            const name = getFunctionName(ref);
            if (name === "comma/queries:listMessages") return livePage;
            return undefined;
          },
          journal: () => undefined,
        }),
      } as unknown as ConvexReactClient;

      let result: ReturnType<typeof useMessages> | undefined;
      function Probe() {
        result = useMessages(convId, null);
        return null;
      }

      openTimings.length = 0;
      markOpenStart(convId, 10);

      const root = createRoot(rootEl);
      try {
        await act(async () => {
          root.render(createElement(ConvexProvider, { client },
            createElement(ChatDirectoryContext.Provider, { value: [] }, createElement(Probe))));
        });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
        expect(result?.loading).toBe(false);
        expect(result?.hasMore).toBe(true);
        expect(result?.messages.map((m) => m.guid)).toEqual(["m-1", "m-2"]);
        expect(openTimings.some((t) => t.chat === convId && t.freshMs !== null)).toBe(true);

        // loadOlder grows count from 50 to 100 on the copy.
        await act(async () => { result?.loadOlder(); });
        expect(copy.followed.some((f) => f.ask === "messages" && f.count === 100)).toBe(true);
        expect(result?.messages.map((m) => m.guid)).toEqual(["m-0", "m-1", "m-2"]);
        expect(result?.hasMore).toBe(false);

        // Live Convex page arrives with different text: comparator corrects immediately to live.
        livePage = {
          page: [makeRow(200, "m-2", "Server edited 2"), makeRow(100, "m-1", "Copy msg 1"), makeRow(50, "m-0", "Older msg")],
          isDone: true,
          continueCursor: "",
        };
        await act(async () => { for (const cb of liveListeners) cb(); });
        expect(result?.messages.find((m) => m.guid === "m-2")?.text).toBe("Server edited 2");
      } finally {
        await act(async () => { root.unmount(); });
      }
    });
  });

  test("useMessageWindow follows copy window when filled and pages before/after via copy.ask without hitting Convex", async () => {
    await withDom(async (rootEl) => {
      const copy = makeFakeCopy({ loaded: true, filled: true, caughtUp: true });
      const convId = "conv-1" as ConversationId;
      const aroundRows = Array.from({ length: 80 }, (_, i) => makeRow(i + 11));
      copy.setAnswer({ ask: "window", conversationId: convId, around: 50 }, { value: aroundRows, complete: true });
      copy.setAnswer({ ask: "window", conversationId: convId, before: 11 }, { value: [makeRow(1)], complete: true });
      copy.setAnswer({ ask: "window", conversationId: convId, after: 90 }, { value: [makeRow(100)], complete: true });
      setCopyRuntimeForTests(createCopyRuntime(copy.link, null));

      let convexQueries = 0;
      const client = {
        watchQuery: () => ({
          onUpdate: () => () => undefined,
          localQueryResult: () => undefined,
          journal: () => undefined,
        }),
        query: (_ref: FunctionReference<"query">, _args: MessageWindowArgs) => {
          convexQueries++;
          return Promise.resolve([]);
        },
      } as unknown as ConvexReactClient;

      let result: ReturnType<typeof useMessageWindow> | undefined;
      function Probe() {
        result = useMessageWindow(convId, { guid: "m-50", dateCreated: 50 });
        return null;
      }

      const root = createRoot(rootEl);
      try {
        await act(async () => {
          root.render(createElement(ConvexProvider, { client }, createElement(Probe)));
        });
        expect(result?.loading).toBe(false);
        expect(result?.messages).toHaveLength(80);
        expect(result?.hasMore).toBe(true);
        expect(result?.hasNewer).toBe(true);

        await act(async () => { result?.loadOlder(); result?.loadNewer(); });
        expect(result?.messages[0]?.guid).toBe("m-1");
        expect(result?.messages.at(-1)?.guid).toBe("m-100");
        expect(convexQueries).toBe(0);
      } finally {
        await act(async () => { root.unmount(); });
      }
    });
  });

  test("back online, a thread shows the server's answer as soon as it is there, not once the copy has caught up", async () => {
    await withDom(async (rootEl) => {
      const copy = makeFakeCopy({ loaded: true, filled: true, caughtUp: false });
      const convId = "conv-1" as ConversationId;
      copy.setAnswer({ ask: "conversation", conversationId: convId }, { value: makeConv(convId, "Alex"), complete: true });
      copy.setAnswer({ ask: "messages", conversationId: convId, count: 50 }, { value: { rows: [makeRow(200), makeRow(100)], done: true }, complete: true });
      let online = false;
      setCopyRuntimeForTests(createCopyRuntime(copy.link, createSideBySide({ store: null, flushAfterMs: 0 }), () => online));
      const liveListeners = new Set<() => void>();
      // m-200 was deleted meanwhile, and m-300 is new.
      const live = { page: [makeRow(300), makeRow(100)], isDone: true, continueCursor: "" };
      const client = {
        watchQuery: (ref: FunctionReference<"query">) => ({
          onUpdate: (cb: () => void) => { liveListeners.add(cb); return () => { liveListeners.delete(cb); }; },
          localQueryResult: () => (online && getFunctionName(ref) === "comma/queries:listMessages" ? live : undefined),
          journal: () => undefined,
        }),
      } as unknown as ConvexReactClient;

      let result: ReturnType<typeof useMessages> | undefined;
      function Probe() {
        result = useMessages(convId, null);
        return null;
      }
      const root = createRoot(rootEl);
      try {
        await act(async () => {
          root.render(createElement(ConvexProvider, { client },
            createElement(ChatDirectoryContext.Provider, { value: [] }, createElement(Probe))));
        });
        expect(result?.messages.map((m) => m.guid), "offline, the copy is all there is").toEqual(["m-100", "m-200"]);
        online = true;
        await act(async () => { for (const cb of [...liveListeners]) cb(); });
        expect(result?.messages.map((m) => m.guid)).toEqual(["m-100", "m-300"]);
      } finally {
        await act(async () => { root.unmount(); });
      }
    });
  });

  test("a page read around a found message is corrected by the server's own, and no longer follows the copy", async () => {
    await withDom(async (rootEl) => {
      const copy = makeFakeCopy({ loaded: true, filled: true, caughtUp: true });
      const convId = "conv-1" as ConversationId;
      const aroundRows = Array.from({ length: 80 }, (_, i) => makeRow(i + 11));
      const older: Question = { ask: "window", conversationId: convId, before: 11 };
      copy.setAnswer({ ask: "window", conversationId: convId, around: 50 }, { value: aroundRows, complete: true });
      copy.setAnswer(older, { value: [makeRow(1, "m-1", "Wrong in the copy"), makeRow(2, "m-2", "Gone from the server")], complete: true });
      setCopyRuntimeForTests(createCopyRuntime(copy.link, null));
      let answered = false;
      const liveListeners = new Set<() => void>();
      const client = {
        watchQuery: (_ref: FunctionReference<"query">, args: MessageWindowArgs) => ({
          onUpdate: (cb: () => void) => { liveListeners.add(cb); return () => { liveListeners.delete(cb); }; },
          localQueryResult: () => (args.around !== undefined ? aroundRows : answered && args.before === 11 ? [makeRow(1, "m-1", "Right on the server")] : undefined),
          journal: () => undefined,
        }),
      } as unknown as ConvexReactClient;

      let result: ReturnType<typeof useMessageWindow> | undefined;
      function Probe() {
        result = useMessageWindow(convId, { guid: "m-50", dateCreated: 50 });
        return null;
      }
      const firstTwo = () => result?.messages.slice(0, 2).map((m) => m.text);
      const root = createRoot(rootEl);
      try {
        await act(async () => { root.render(createElement(ConvexProvider, { client }, createElement(Probe))); });
        await act(async () => { result?.loadOlder(); });
        expect(firstTwo(), "until the server has answered").toEqual(["Wrong in the copy", "Gone from the server"]);
        answered = true;
        await act(async () => { for (const cb of [...liveListeners]) cb(); });
        expect(firstTwo()).toEqual(["Right on the server", "m-11"]);
        await act(async () => { copy.setAnswer(older, { value: [makeRow(1, "m-1", "Wrong again")], complete: true }); });
        expect(firstTwo()).toEqual(["Right on the server", "m-11"]);
      } finally {
        await act(async () => { root.unmount(); });
      }
    });
  });

  test("useMessages matches Convex CanLoadMore with identical rows when copyPage.done is true, catches missing rows, and cancels diff timer on unmount", async () => {
    await withDom(async (rootEl) => {
      let nowMs = 10_000;
      const timers = new Map<number, { run: () => void; at: number }>();
      let nextTimerId = 1;
      const sbs = createSideBySide({
        store: null,
        flushAfterMs: 0,
        now: () => nowMs,
        after: (ms, run) => {
          const id = nextTimerId++;
          timers.set(id, { run, at: nowMs + ms });
          return () => { timers.delete(id); };
        },
      });
      const copy = makeFakeCopy({ loaded: true, filled: true, caughtUp: true });
      const convId = "conv-canloadmore" as ConversationId;
      const rows = [makeRow(200, "m-2", "Msg 2"), makeRow(100, "m-1", "Msg 1")];
      copy.setAnswer({ ask: "conversation", conversationId: convId }, { value: makeConv(convId, "Sam"), complete: true });
      copy.setAnswer({ ask: "messages", conversationId: convId, count: 50 }, { value: { rows, done: true }, complete: true });
      setCopyRuntimeForTests(createCopyRuntime(copy.link, sbs));

      let livePage: { page: Rows; isDone: boolean; continueCursor: string } = {
        page: rows,
        isDone: false,
        continueCursor: "tapbacks-only-tail",
      };
      const liveListeners = new Set<() => void>();
      const client = {
        watchQuery: (ref: FunctionReference<"query">) => ({
          onUpdate: (cb: () => void) => { liveListeners.add(cb); return () => { liveListeners.delete(cb); }; },
          localQueryResult: () => (getFunctionName(ref) === "comma/queries:listMessages" ? livePage : undefined),
          journal: () => undefined,
        }),
      } as unknown as ConvexReactClient;

      let result: ReturnType<typeof useMessages> | undefined;
      function Probe() {
        result = useMessages(convId, null);
        return null;
      }

      const root = createRoot(rootEl);
      try {
        await act(async () => {
          root.render(createElement(ConvexProvider, { client },
            createElement(ChatDirectoryContext.Provider, { value: [] }, createElement(Probe))));
        });
        // 1. Convex CanLoadMore (isDone: false) + identical rows + copyPage.done: true -> matches cleanly with 0 diffs!
        expect(result?.messages.map((m) => m.guid)).toEqual(["m-1", "m-2"]);
        expect(timers.size).toBe(0);
        expect(sbs.isFallenBack()).toBe(false);

        // 2. If Convex actually has an extra visible row while copyPage.done === true -> MUST fail comparison!
        livePage = {
          page: [...rows, makeRow(50, "m-0", "Missing from copy")],
          isDone: false,
          continueCursor: "more",
        };
        await act(async () => { for (const cb of liveListeners) cb(); });
        expect(result?.messages.map((m) => m.guid)).toEqual(["m-0", "m-1", "m-2"]);
        expect(timers.size).toBe(1);

        // 3. Unmounting cancels the pending diff timer so advancing past 10 s never trips a phantom longDiff fallback!
        await act(async () => { root.unmount(); });
        expect(timers.size).toBe(0);
        nowMs += 20_000;
        for (const t of [...timers.values()]) if (t.at <= nowMs) t.run();
        expect(sbs.isFallenBack()).toBe(false);
        const totalLongDiffs = Object.values(sbs.readRecord().days).reduce((sum, d) => sum + d.longDiffs, 0);
        expect(totalLongDiffs).toBe(0);
      } finally {
        await act(async () => { root.unmount(); });
      }
    });
  });

  test("useMessages still corrects rows the server has answered after the copy has paged further back", async () => {
    await withDom(async (rootEl) => {
      const clock = fakeClock();
      const sbs = createSideBySide({ store: null, now: clock.now, after: clock.after, flushAfterMs: 0 });
      const copy = makeFakeCopy({ loaded: true, filled: true, caughtUp: true });
      const convId = "conv-1" as ConversationId;
      const rows = Array.from({ length: 200 }, (_, i) => makeRow(200 - i));
      copy.setAnswer({ ask: "conversation", conversationId: convId }, { value: makeConv(convId, "Alex"), complete: true });
      for (const count of [50, 100, 150]) copy.setAnswer({ ask: "messages", conversationId: convId, count }, { value: { rows: rows.slice(0, count), done: false }, complete: true });
      setCopyRuntimeForTests(createCopyRuntime(copy.link, sbs));

      const pages = new Map<string | null, unknown>([[null, { page: rows.slice(0, 50), isDone: false, continueCursor: "50" }]]);
      const liveListeners = new Set<() => void>();
      const client = {
        watchQuery: (ref: FunctionReference<"query">, args: { paginationOpts?: { cursor: string | null } }) => ({
          onUpdate: (cb: () => void) => { liveListeners.add(cb); return () => { liveListeners.delete(cb); }; },
          localQueryResult: () => (getFunctionName(ref) === "comma/queries:listMessages" ? pages.get(args.paginationOpts!.cursor) : undefined),
          journal: () => undefined,
        }),
      } as unknown as ConvexReactClient;
      const tell = () => act(async () => { for (const cb of [...liveListeners]) cb(); });

      let result: ReturnType<typeof useMessages> | undefined;
      function Probe() {
        result = useMessages(convId, null);
        return null;
      }
      const root = createRoot(rootEl);
      try {
        await act(async () => {
          root.render(createElement(ConvexProvider, { client },
            createElement(ChatDirectoryContext.Provider, { value: [] }, createElement(Probe))));
        });
        // A quick scroll up: the copy answers both pages before the server's second one lands.
        await act(async () => { result?.loadOlder(); });
        await act(async () => { result?.loadOlder(); });
        expect(result?.messages).toHaveLength(150);
        pages.set("50", { page: rows.slice(50, 100), isDone: false, continueCursor: "100" });
        pages.set("100", { page: rows.slice(100, 150), isDone: false, continueCursor: "150" });
        await tell();

        // The newest message is edited, and the copy misses it.
        pages.set(null, { page: [makeRow(200, "m-200", "Edited on the server"), ...rows.slice(1, 50)], isDone: false, continueCursor: "50" });
        await tell();
        expect(result?.messages.at(-1)?.text).toBe("Edited on the server");
        await act(async () => { clock.advance(LONG_DIFF_MS + 100); });
        expect(sbs.isFallenBack()).toBe(true);
      } finally {
        await act(async () => { root.unmount(); });
      }
    });
  });
});
