import { expect, mock, test } from "bun:test";

if (process.env.COMMA_CHAT_PAGES_CHILD !== "1") {
  test("the conversation list reads each row once", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir,
      env: { ...process.env, COMMA_CHAT_PAGES_CHILD: "1" },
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
  const { ConvexProvider } = await import("convex/react");
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost/" });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  mock.module("react-native", () => ({ Platform: { OS: "web" } }));
  mock.module("@/lib/settings", () => ({ useAgentSettings: () => ({ agentPane: false }) }));

  const TOTAL = 1065;
  const conversation = (index: number) => ({
    _id: `c${index}`, primaryChatGuid: `guid-${index}`, displayName: `c${index}`, isGroup: false, hasGroupPhoto: false,
    participants: [], isSpam: false,
    lastMessage: { guid: `m-${index}`, text: "hi", dateCreated: TOTAL - index, isFromMe: false, senderName: null, hasAttachments: false },
    unreadCount: 0, flags: { unresponded: true, waiting: false, unread: false, mutedUnresponded: false, pinned: false },
  });
  type Opts = { numItems: number; cursor: string | null; endCursor?: string };

  // Stands in for the deployment: each distinct page query executes once, and a page offers a split point as Convex's does.
  const rowsRead = new Map<string, number>();
  const live = new Set<string>();
  const arrived = new Map<string, unknown>();
  const client = {
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
    connectionState: () => ({ isWebSocketConnected: true, connectionRetries: 0 }),
    subscribeToConnectionState: () => () => undefined,
    watchQuery: (_query: unknown, args: { paginationOpts: Opts }) => {
      const key = JSON.stringify(args.paginationOpts);
      const start = Number(args.paginationOpts.cursor ?? 0);
      const end = Math.min(args.paginationOpts.endCursor ? Number(args.paginationOpts.endCursor) : start + args.paginationOpts.numItems, TOTAL);
      const result = {
        page: Array.from({ length: end - start }, (_, i) => conversation(start + i)),
        isDone: end >= TOTAL,
        continueCursor: String(end),
        splitCursor: String(Math.floor((start + end) / 2)),
        pageStatus: null,
      };
      return {
        onUpdate: (callback: () => void) => {
          live.add(key);
          setTimeout(() => {
            if (!arrived.has(key)) rowsRead.set(key, end - start);
            arrived.set(key, result);
            callback();
          });
          return () => live.delete(key);
        },
        localQueryResult: () => arrived.get(key),
        journal: () => undefined,
      };
    },
  };

  const { useConvexChats } = await import("./use-chats");
  let loaded = 0;
  function Probe() {
    loaded = useConvexChats().chats?.length ?? 0;
    return null;
  }
  const root = createRoot(document.getElementById("root")!);
  await act(async () => {
    root.render(createElement(ConvexProvider, { client: client as never }, createElement(Probe)));
  });
  for (let tick = 0; tick < 500 && loaded < TOTAL; tick++) await act(() => new Promise((resolve) => setTimeout(resolve)));

  test("a full load reads each conversation once, and no page a message re-runs holds over 50 rows", () => {
    expect(loaded, "every conversation loads").toBe(TOTAL);
    expect([...rowsRead.values()].reduce((sum, rows) => sum + rows, 0), "rows read across page queries").toBe(TOTAL);
    expect(Math.max(...[...live].map((key) => rowsRead.get(key) ?? 0)), "rows in the largest live page").toBeLessThanOrEqual(50);
  });
}
