import { afterEach, expect, test } from "bun:test";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { ConversationId } from "@shared/types";
import { createCopyRuntime } from "@/device-copy/boot";
import type { Answer, Question } from "@/device-copy/port";
import { resetCopyForTests, setCopyRuntimeForTests } from "@/lib/copy-start";
import { ChatDirectoryContext } from "./use-chat-directory";
import { useMessages } from "./use-messages";

const CONVERSATION = "conv-1" as ConversationId;
const messageRow = (at: number) => ({
  _id: `m-${at}`, _creationTime: at, guid: `m-${at}`, conversationId: CONVERSATION, chatGuid: "chat", dateCreated: at, isFromMe: false, text: `m-${at}`,
  service: "iMessage", error: 0, edited: false, retracted: false, isTapback: false, reactions: [], isGroupEvent: false, mentions: [], attachmentGuids: [],
  sourceVersion: 1, attachments: [],
});
const rows = Array.from({ length: 120 }, (_, i) => messageRow(120 - i));

/** A thread offline over a copy that takes a moment to answer, as its worker does. `shown` is how many rows each render had. */
async function offline(use: () => { shown: number; more: () => void }, run: (thread: { shown: number[]; more: () => Promise<void>; erase: () => Promise<void> }) => Promise<void>) {
  const dom = new JSDOM("<div id='root'></div>");
  const before = { window: globalThis.window, document: globalThis.document, requestAnimationFrame: globalThis.requestAnimationFrame };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1; } });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  let held = true;
  const follows = new Map<Question, (answer: Answer) => void>();
  const answer = (question: Question): Answer => question.ask === "messages" && held
    ? { value: { rows: rows.slice(0, question.count), done: question.count >= rows.length }, complete: true } : { value: { rows: [], done: false }, complete: false };
  setCopyRuntimeForTests(createCopyRuntime({
    ask: async (question) => answer(question), act: async () => null, status: () => ({ loaded: true, filled: held, caughtUp: false }), onStatus: () => () => undefined,
    follow: (question, onAnswer) => {
      follows.set(question, onAnswer);
      const timer = setTimeout(() => onAnswer(answer(question)), 5);
      return () => { clearTimeout(timer); follows.delete(question); };
    },
  }, null));
  const client = { watchQuery: () => ({ onUpdate: () => () => undefined, localQueryResult: () => undefined, journal: () => undefined }) } as unknown as ConvexReactClient;
  const shown: number[] = [];
  let more!: () => void;
  function Probe() {
    const thread = use();
    shown.push(thread.shown);
    more = thread.more;
    return null;
  }
  const root = createRoot(dom.window.document.getElementById("root")!);
  const wait = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  try {
    await act(async () => { root.render(createElement(ConvexProvider, { client }, createElement(ChatDirectoryContext.Provider, { value: [] }, createElement(Probe)))); });
    await wait();
    await run({
      shown,
      more: async () => { await act(async () => { more(); }); await wait(); },
      erase: () => act(async () => { held = false; for (const [question, onAnswer] of follows) onAnswer(answer(question)); }),
    });
  } finally {
    await act(async () => { root.unmount(); });
    Object.assign(globalThis, before);
    dom.window.close();
  }
}

afterEach(() => { resetCopyForTests(); });

const useChat = () => {
  const { messages, loadOlder } = useMessages(CONVERSATION, null);
  return { shown: messages.length, more: loadOlder };
};

test("scrolling back in a chat offline keeps what is on screen until the older messages are there", async () => {
  await offline(useChat, async ({ shown, more }) => {
    expect(shown.at(-1)).toBe(50);
    const from = shown.length;
    await more();
    await more();
    expect(shown.at(-1)).toBe(120);
    expect(Math.min(...shown.slice(from)), "never fewer than before").toBe(50);
  });
});

test("a copy that was erased leaves nothing on screen", async () => {
  await offline(useChat, async ({ shown, erase }) => {
    expect(shown.at(-1)).toBe(50);
    await erase();
    expect(shown.at(-1)).toBe(0);
  });
});
