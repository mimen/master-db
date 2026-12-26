import { expect, mock, test } from "bun:test";
import type { ConversationId } from "@shared/types";

/**
 * The composer's drafts over the real Convex client and React, with only the server's side of the socket scripted.
 * React runs an effect after it draws, so an effect can hold an answer the client has already replaced.
 */
if (process.env.COMMA_DRAFT_ORDER_CHILD !== "1") {
  test("a sent message's saved draft never returns to the composer, whatever order Convex and React finish in", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir,
      env: { ...process.env, COMMA_DRAFT_ORDER_CHILD: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  }, 30_000);
} else {
  const { JSDOM } = await import("jsdom");
  const { createElement, useCallback, useLayoutEffect, useState } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ConvexProvider, ConvexReactClient, useQuery } = await import("convex/react");
  const dom = new JSDOM("<div id='root'></div>");
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });

  type Row = { conversationId: string; text: string; updatedAt: number } | null;
  type Mutated = (text: string, answer: () => void) => void;
  type Sent = { type: string; requestId: number; newVersion: number; modifications: Array<{ type: string; queryId: number }>; args: [{ text: string }] };
  const stamp = (ts: number) => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(BigInt(ts));
    return bytes.toString("base64");
  };

  /** Convex's side: one draft, its live queries, and the order it answers in. */
  const server: {
    row: Row; ts: number; querySet: number; queries: Set<number>; socket: ScriptedSocket | null; onSave: Mutated | null;
    show(querySet?: number): void; hear(message: Sent): void;
  } = {
    row: null,
    ts: 0,
    querySet: 0,
    queries: new Set(),
    socket: null,
    onSave: null,
    /** One transition: the draft as it stands, to every live query. */
    show(querySet = server.querySet) {
      const from = { querySet: server.querySet, identity: 0, ts: stamp(server.ts) };
      server.querySet = querySet;
      server.ts++;
      server.socket?.receive({
        type: "Transition", startVersion: from, endVersion: { querySet, identity: 0, ts: stamp(server.ts) },
        modifications: [...server.queries].map((queryId) => ({ type: "QueryUpdated", queryId, value: server.row, logLines: [], journal: null })),
      });
    },
    hear(message: Sent) {
      if (message.type === "ModifyQuerySet") {
        for (const change of message.modifications) if (change.type === "Add") server.queries.add(change.queryId);
        queueMicrotask(() => server.show(message.newVersion));
      }
      if (message.type !== "Mutation") return;
      const { text } = message.args[0];
      const answer = () => {
        server.row = text ? { conversationId: "one", text, updatedAt: server.ts } : null;
        server.socket?.receive({ type: "MutationResponse", requestId: message.requestId, success: true, result: null, ts: stamp(server.ts + 1), logLines: [] });
        server.show();
      };
      if (server.onSave) server.onSave(text, answer);
      else queueMicrotask(answer);
    },
  };
  class ScriptedSocket {
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    readyState = 1;
    constructor() {
      server.socket = this;
      setTimeout(() => this.onopen?.(), 0);
    }
    send(data: string) { server.hear(JSON.parse(data) as Sent); }
    receive(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
    close() {
      this.readyState = 3;
      queueMicrotask(() => this.onclose?.({ code: 1000, reason: "" }));
    }
  }

  const convexClient = new ConvexReactClient("https://example-123.convex.cloud", {
    unsavedChangesWarning: false, logger: false, webSocketConstructor: ScriptedSocket as unknown as typeof WebSocket,
  });
  mock.module("@/lib/identity", () => ({ convexClient }));
  mock.module("@/lib/convex-auth", () => ({ useConvexAuth: () => ({ isAuthenticated: true }) }));
  mock.module("@/lib/toast", () => ({ showToast: () => {} }));
  mock.module("@react-native-async-storage/async-storage", () => ({ default: { getItem: async () => null, setItem: async () => {} } }));
  const { useComposerDraft } = await import("./use-composer-draft");
  const { setDraft } = await import("@/lib/drafts");
  const { commaApi } = await import("@/lib/convex-api");

  const ONE = "one" as ConversationId;
  const field = { text: "", history: [] as string[] };
  let events: { onFocus(): void; onBlur(): void } | null = null;
  let onDrawn: ((text: string) => void) | null = null;
  function Composer() {
    const [, show] = useState("");
    // Steady, as the composer's own is: a new one would start the draft session over.
    const load = useCallback((text: string) => {
      field.text = text;
      field.history.push(text);
      show(text);
    }, []);
    const sync = useComposerDraft(ONE, false, load);
    const drawn = useQuery(commaApi.getDraft, { conversationId: ONE })?.text;
    // Longer than React's 5 ms slice, so it lets the socket in between drawing and running effects, as a busy page does.
    const end = performance.now() + 8;
    while (performance.now() < end);
    useLayoutEffect(() => {
      events = sync;
      if (drawn) onDrawn?.(drawn);
    });
    return null;
  }
  const type = (text: string) => { field.text = text; setDraft(ONE, text); };
  /** Waits for the field to show `text`; a pause of its own length can't say whether it ever would. */
  const shows = async (text: string) => {
    for (const end = Date.now() + 3_000; field.text !== text && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(field.text).toBe(text);
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

  test("the composer over the real Convex client", async () => {
    createRoot(document.getElementById("root")!).render(createElement(ConvexProvider, { client: convexClient } as never, createElement(Composer)));
    while (server.querySet === 0) await settle();
    await settle();
    events!.onFocus();

    // Enter while the draft's own save is on its way. Convex answers the clear just after React draws the saved text.
    // A client that never draws it gets the answer after a pause.
    let answerSave = () => {};
    let saving = false;
    let cleared = () => {};
    const clearing = new Promise<void>((resolve) => { cleared = resolve; });
    server.onSave = (text, answer) => {
      if (text) { answerSave = answer; saving = true; return; }
      onDrawn = () => { onDrawn = null; queueMicrotask(() => { answer(); cleared(); }); };
      setTimeout(() => onDrawn?.("nothing"), 250);
    };
    type("on my way");
    // Leaving the field saves at once; the pause that normally does it is 600 ms.
    events!.onBlur();
    events!.onFocus();
    while (!saving) await settle();
    type("");
    answerSave();
    await clearing;
    await settle();
    expect(field).toEqual({ text: "", history: [] });
    expect(server.row).toBeNull();

    // A bot may still draft the very same words, revise them and take them back, with the cursor in the composer.
    for (const text of ["on my way", "on my way, 5 minutes", ""]) {
      server.row = text ? { conversationId: "one", text, updatedAt: server.ts } : null;
      server.show();
      await shows(text);
    }

    // Typing is never replaced.
    server.onSave = () => {};
    type("mine");
    server.row = { conversationId: "one", text: "theirs", updatedAt: server.ts };
    server.show();
    await settle();
    expect(field.text).toBe("mine");
    await convexClient.close();
    dom.window.close();
  });
}
