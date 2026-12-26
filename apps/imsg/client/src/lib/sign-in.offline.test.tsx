import { expect, mock, test } from "bun:test";
import type { ChatSummary, Message } from "@shared/types";
import type { FromWorker, ToWorker } from "@/device-copy/wire";

/**
 * Comma started without a connection, from the sign-in to the screen and the disk. The page's own modules run here: the
 * sign-in, the Convex client and its socket, the list, the crash screen, and the device copy with its worker. Only the
 * network, the disk and the two servers are made up. Each scenario needs a page of its own, so each runs in a child.
 */
const SCENARIOS = {
  back: "the network comes back: signed in, nothing crashed, the copy is whole and a message written offline is sent",
  slowMini: "after more than a minute offline Convex answers before the Mini does: nothing is asked without a sign-in",
  deadWifi: "on Wi-Fi that reaches nothing it says that it is offline within seconds, and recovers without the Mini",
  ownSession: "the Mini stays out of reach: the device's own session signs it in",
  miniLater: "the Mini is out of reach and the device has no session of its own: it waits, and that is no refusal",
  renewal: "a token that runs out while the page is offline is renewed once it is back",
  asleep: "a machine that sleeps for longer than its token lasts is signed in again, and nothing is asked without a sign-in",
  slowAnswers: "signed in, but Convex takes half a minute to answer: the copy stays, says that it is catching up, and a message goes out at once",
  refused: "a device whose session was taken away erases its copy after three refusals a minute apart, not before",
} as const;
type Scenario = keyof typeof SCENARIOS;

const scenario = process.env.COMMA_SIGN_IN_CHILD as Scenario | undefined;
if (!scenario) {
  for (const [name, title] of Object.entries(SCENARIOS)) {
    test(title, async () => {
      const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
        cwd: import.meta.dir, env: { ...process.env, COMMA_SIGN_IN_CHILD: name, EXPO_PUBLIC_CONVEX_URL: "https://made-up-animal-1.convex.cloud" }, stdout: "pipe", stderr: "pipe",
      });
      const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
    }, 40_000);
  }
} else {
  /* -------------------------------------------------------------- time: a second passes in 20 ms */
  const SPEED = 50;
  const real = { now: Date.now, setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
  const began = real.now();
  Date.now = () => began + (real.now() - began) * SPEED;
  const short = (ms = 0) => (ms >= 100 ? ms / SPEED : ms);
  globalThis.setTimeout = ((run: () => void, ms?: number, ...args: []) => real.setTimeout(run, short(ms), ...args)) as typeof setTimeout;
  globalThis.setInterval = ((run: () => void, ms?: number, ...args: []) => real.setInterval(run, short(ms), ...args)) as typeof setInterval;
  const seconds = (count: number) => new Promise((resolve) => real.setTimeout(resolve, (count * 1000) / SPEED));
  async function until(what: string, done: () => boolean, limit = 120): Promise<void> {
    for (const end = Date.now() + limit * 1000; !done();) {
      if (Date.now() > end) throw new Error(`never: ${what}\n${JSON.stringify(state())}`);
      await seconds(0.25);
    }
  }

  /* -------------------------------------------------------------- the network and the two servers */
  /** "gone" fails at once, as without a network. "silent" never answers, as on Wi-Fi that reaches nothing. */
  type Reach = "up" | "gone" | "silent";
  const net = { convex: "up" as Reach, mini: "up" as Reach };
  let tokenLasts = 3600;
  const token = (who: string) => {
    const now = Math.floor(Date.now() / 1000);
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    return `${part({ alg: "none" })}.${part({ sub: who, iat: now, exp: now + tokenLasts, n: Math.random() })}.x`;
  };
  const CHAT = "chat-1";
  const row = (text: string) => ({
    _id: CHAT, _creationTime: 1, platform: "imessage", accountId: "acc", conversationKey: "dm:+15550001111", primaryChatGuid: "iMessage;-;+15550001111", chatGuids: ["iMessage;-;+15550001111"],
    displayName: "+15550001111", kind: "dm", isGroup: false, participants: [{ address: "+15550001111", name: null }], isSpam: false, lastMessageAt: 1, updatedAt: 1,
    lastMessage: { guid: "m1", text, dateCreated: 1, isFromMe: false, senderName: null, hasAttachments: false },
  });
  const server = {
    row: row("from yesterday"),
    seq: 1,
    /** Convex no longer knows the device's session. */
    sessionGone: false,
    refusedReads: 0,
    refusedFirstAt: 0,
    sent: [] as string[],
    refusedSends: 0,
  };
  const place = () => [server.seq, ...Array.from({ length: SHARDS - 1 }, () => 0)];
  function answer(path: string, args: { after?: number[]; table?: string }): unknown {
    if (path === "comma/copy:terms") return { views: "other", version: 1 };
    if (path === "comma/copy:follow") {
      return { version: 1, place: place(), rows: args.after && args.after[0]! < server.seq ? [{ table: "comma_conversations", id: CHAT, row: server.row }] : [], urls: {}, more: false, refill: false };
    }
    if (path === "comma/copy:fill") return { rows: args.table === "comma_conversations" ? [server.row] : [], urls: {}, cursor: "", done: true };
    if (path === "comma/queries:listConversations") {
      const { _creationTime: _, conversationKey: _key, chatGuids: _guids, lastMessageAt: _at, updatedAt: _updated, ...shown } = server.row;
      return { page: [{ ...shown, hasGroupPhoto: false, groupPhotoUrl: null, unreadCount: 0 }], isDone: true, continueCursor: "end" };
    }
    if (path === "comma/outbox:getCommand") return { status: "sent", result: { kind: "send", ok: true, guid: "sent-1", gmail: { internalDate: 2 } } };
    return [];
  }

  const u64 = (value: number) => { const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(value)); return bytes.toString("base64"); };
  let ts = 1;
  /** Connected and signed in, but no query has its answer yet. */
  let silent = false;
  const sockets = new Set<Socket>();
  /** Convex's side of one connection, as far as the client uses it. */
  class Socket {
    static readonly OPEN = 1;
    onopen: (() => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    onerror: ((event: object) => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    readyState = 0;
    private at = { querySet: 0, identity: 0, ts: 0 };
    private who: { exp: number } | null = null;
    /** It refused a token. Convex says so, hangs up, and answers nothing else on that connection. */
    private hungUp = false;
    private readonly queries = new Map<number, { path: string; args: object }>();
    private readonly ping: ReturnType<typeof setInterval>;
    constructor(readonly url: string) {
      sockets.add(this);
      real.setTimeout(() => {
        if (net.convex === "gone") this.drop();
        else if (net.convex === "up" && this.readyState === 0) { this.readyState = 1; this.onopen?.(); }
      }, 2);
      this.ping = real.setInterval(() => { if (this.readyState === 1 && net.convex === "up") this.say({ type: "Ping" }); }, 10_000 / SPEED);
    }
    drop() {
      if (this.readyState === 3) return;
      this.close();
      this.onerror?.({});
      this.onclose?.({ code: 1006, reason: "" });
    }
    close() { this.readyState = 3; clearInterval(this.ping); sockets.delete(this); }
    private say(message: object) { real.setTimeout(() => { if (this.readyState === 1 && net.convex === "up") this.onmessage?.({ data: JSON.stringify(message) }); }, 1); }
    /** Every query again, at a new moment. */
    transition(next: Partial<{ querySet: number; identity: number }> = {}) {
      const start = this.at;
      this.at = { ...start, ...next, ts: ++ts };
      const wire = (at: typeof start) => ({ ...at, ts: u64(at.ts) });
      const refusal = { errorMessage: "[Request ID: 1] Server Error\nUncaught ConvexError: Unauthorized", errorData: "Unauthorized" };
      const modifications = silent ? [] : [...this.queries].map(([queryId, { path, args }]) => {
        if (this.who) return { type: "QueryUpdated", queryId, value: answer(path, args), logLines: [], journal: null };
        server.refusedReads++;
        server.refusedFirstAt ||= Date.now();
        return { type: "QueryFailed", queryId, ...refusal, logLines: [], journal: null };
      });
      this.say({ type: "Transition", startVersion: wire(start), endVersion: wire(this.at), modifications });
    }
    send(data: string) {
      if (this.readyState !== 1 || this.hungUp || net.convex !== "up") return;
      const message = JSON.parse(data) as { type: string; tokenType?: string; value?: string; baseVersion: number; newVersion: number; requestId: number; udfPath: string;
        modifications: { type: string; queryId: number; udfPath: string; args: object[] }[] };
      if (message.type === "Authenticate") {
        const claims = message.tokenType === "User" ? JSON.parse(Buffer.from(message.value!.split(".")[1]!, "base64url").toString()) as { exp: number } : null;
        if (claims && claims.exp * 1000 <= Date.now()) {
          this.hungUp = true;
          this.say({ type: "AuthError", error: "Token expired", baseVersion: message.baseVersion, authUpdateAttempted: true });
          real.setTimeout(() => { if (this.readyState === 1) { this.close(); this.onclose?.({ code: 1000, reason: "" }); } }, 2);
          return;
        }
        this.who = claims;
        this.transition({ identity: message.baseVersion + 1 });
      } else if (message.type === "ModifyQuerySet") {
        for (const { type, queryId, udfPath, args } of message.modifications) if (type === "Add") this.queries.set(queryId, { path: udfPath, args: args[0]! }); else this.queries.delete(queryId);
        this.transition({ querySet: message.newVersion });
      } else if (message.type === "Mutation") {
        if (this.who) server.sent.push(message.udfPath); else server.refusedSends++;
        this.say({ type: "MutationResponse", requestId: message.requestId, logLines: [], ...(this.who ? { success: true, result: "command-1", ts: u64(++ts) } : { success: false, result: "Unauthorized", errorData: "Unauthorized" }) });
        this.transition();
      }
    }
  }
  const reach = (convex: Reach, mini: Reach = convex) => {
    Object.assign(net, { convex, mini });
    if (convex === "gone") for (const socket of [...sockets]) socket.drop();
  };
  /** The server says something new, to whoever is listening. */
  const news = (text: string) => { server.seq++; server.row = row(text); if (net.convex === "up") for (const socket of sockets) if (socket.readyState === 1) socket.transition(); };

  const through = async <T,>(how: Reach, signal: AbortSignal | null | undefined, reply: () => T): Promise<T> => {
    await seconds(0.05);
    if (how === "gone") throw new TypeError("Load failed");
    if (how === "silent") return await new Promise<T>((_, reject) => { signal?.addEventListener("abort", () => reject(new Error("aborted"))); });
    return reply();
  };
  let renewals = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/convex-token")) {
      return await through(net.mini, init?.signal, () => Response.json(url.includes("session=1") ? { token: token("own"), refreshToken: "own-minted" } : { token: token("mini") }));
    }
    if (!url.endsWith("/api/action")) throw new Error(`nothing should ask ${url}`);
    return await through(net.convex, init?.signal, () => {
      renewals++;
      return Response.json({ status: "success", logLines: [], value: { tokens: server.sessionGone ? null : { token: token("own"), refreshToken: `own-${renewals}` } } });
    });
  }) as typeof fetch;

  /* -------------------------------------------------------------- the browser and the disk */
  const { JSDOM } = await import("jsdom");
  const { SHARDS } = await import("../../../../../convex/comma/followed");
  const dom = new JSDOM('<meta name="comma-copy-worker" content="/copy-worker.js"><div id="root"></div>', { url: "http://localhost/", pretendToBeVisual: true });
  Object.assign(dom.window, { __TAURI__: { core: { invoke: async () => btoa("k".repeat(32)) } } });
  let online = true;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { get onLine() { return online; }, userAgent: "test" } });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, Event: dom.window.Event, WebSocket: Socket });
  // The page's own listeners are on `window`, and the sign-in's on the global scope, which in a browser is the same object.
  for (const name of ["addEventListener", "removeEventListener", "dispatchEvent"] as const) Object.assign(globalThis, { [name]: dom.window[name].bind(dom.window) });
  const setOnline = (value: boolean) => { online = value; dom.window.dispatchEvent(new dom.window.Event(value ? "online" : "offline")); };

  const disk = new Map<string, Uint8Array>();
  const secrets = new Map<string, string>();
  const same = (a?: Uint8Array | null, b?: Uint8Array | null) => String(a ?? null) === String(b ?? null);
  type Write = { store: string; key: string; value: Uint8Array | null };
  const storage = {
    get: async (store: string, key: string) => disk.get(`${store}\n${key}`) ?? null,
    entries: async (store: string) => [...disk].filter(([key]) => key.startsWith(`${store}\n`)).map(([key, value]) => [key.slice(store.length + 1), value] as [string, Uint8Array]),
    commit: async (writes: readonly Write[], only?: Write) => {
      if (only && !same(disk.get(`${only.store}\n${only.key}`), only.value)) return false;
      for (const { store, key, value } of writes) if (value) disk.set(`${store}\n${key}`, value); else disk.delete(`${store}\n${key}`);
      return true;
    },
    clear: async () => { disk.clear(); },
    tellOthers: () => undefined,
    onOthers: () => () => undefined,
  };
  const cipher = { seal: async (bytes: Uint8Array) => bytes, open: async (bytes: Uint8Array) => bytes };
  mock.module("@/device-copy/web-storage", () => ({
    openDatabase: async () => ({}), webStorage: () => storage, webCipher: async () => cipher,
    webSecrets: () => ({
      getItem: async (name: string) => secrets.get(name) ?? null, setItem: async (name: string, value: string) => { secrets.set(name, value); },
      removeItem: async (name: string) => { secrets.delete(name); }, getAllKeys: async () => [...secrets.keys()],
    }),
  }));
  mock.module("@react-native-async-storage/async-storage", () => ({ default: { getItem: async () => null, setItem: async () => undefined, removeItem: async () => undefined, getAllKeys: async () => [] } }));

  // The worker's own global scope, and the page's handle on it.
  const scope: { onmessage: ((event: { data: ToWorker }) => void) | null; postMessage(message: FromWorker): void } = {
    onmessage: null, postMessage: (message) => { queueMicrotask(() => handle?.onmessage?.({ data: message })); },
  };
  let handle: PageWorker | null = null;
  class PageWorker {
    onmessage: ((event: { data: FromWorker }) => void) | null = null;
    constructor() { handle = this; }
    postMessage(message: ToWorker) { queueMicrotask(() => scope.onmessage?.({ data: message })); }
  }
  const pageSelf = globalThis.self;
  Object.defineProperty(globalThis, "self", { configurable: true, writable: true, value: scope });
  await import("@/device-copy/worker");
  Object.defineProperty(globalThis, "self", { configurable: true, writable: true, value: pageSelf });
  Object.assign(globalThis, { Worker: PageWorker });

  /* -------------------------------------------------------------- the page */
  const { createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const pass = (tag: string) => ({ children, accessibilityLabel }: { children?: unknown; accessibilityLabel?: string }) => createElement(tag, { "aria-label": accessibilityLabel }, children as never);
  mock.module("react-native", () => ({ Platform: { OS: "web" }, Pressable: pass("button"), Text: pass("span"), View: pass("div") }));
  mock.module("@/lib/settings", () => ({ useAgentSettings: () => ({ agentPane: false }) }));
  mock.module("@/lib/app-error-fallback", () => { throw new Error("not needed here"); });
  for (const quiet of ["error", "warn", "log"] as const) console[quiet] = () => undefined;

  /** A copy as an earlier run of the app left it. */
  const { createDeviceCopy } = await import("@/device-copy");
  const earlier = createDeviceCopy({
    server: { query: async (name, args) => answer(name, args), mutate: async () => null, watch: (name, args, onValue) => { queueMicrotask(() => onValue(answer(name, args))); return () => undefined; }, connected: () => true, onConnection: () => () => undefined },
    storage, cipher, now: Date.now, after: (ms, run) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); },
  });
  await earlier.start();
  while (!earlier.status().caughtUp) await seconds(0.5);
  earlier.stop();
  const own = (mintedAt = Date.now()) => secrets.set("comma.convex.ownSession", JSON.stringify({ refreshToken: "own-0", mintedAt }));

  const { ClientAuthProvider } = await import("./convex-auth");
  const { AppErrorBoundary } = await import("./app-error-boundary");
  const { ChatDirectoryProvider, useChats } = await import("@/hooks/use-chats");
  const { pendingSends } = await import("./pending-sends");
  let list: (string | undefined)[] = [];
  let bar: string | null = null;
  let shown: ChatSummary | undefined;
  /** How often the list went empty after it had been there. */
  let blanks = 0;
  function Screen() {
    const before = list.length;
    const { chats, error } = useChats("all", "all");
    list = chats.map((chat) => chat.lastMessage?.text);
    shown = chats[0];
    if (before > 0 && list.length === 0) blanks++;
    bar = error;
    return null;
  }
  const open = () => createRoot(dom.window.document.getElementById("root")!, { onCaughtError: () => undefined })
    .render(createElement(AppErrorBoundary, null, createElement(ClientAuthProvider, null, createElement(ChatDirectoryProvider, null, createElement(Screen)))));
  const crashed = () => dom.window.document.querySelector("[aria-label='Reload app']") !== null;
  const copyKept = () => disk.has("meta\nmeta");
  const state = () => ({ list, bar, crashed: crashed(), copyKept: copyKept(), blanks, refusedReads: server.refusedReads, sent: server.sent, refusedSends: server.refusedSends });
  const well = { crashed: false, copyKept: true, blanks: 0, refusedReads: 0, refusedSends: 0 };
  /** Writes a message in the one conversation, and says what became of it. */
  let outcome = "waiting";
  const write = () => { pendingSends.send(shown!, { text: "written offline" }).then(() => { outcome = "sent"; }, (error: unknown) => { outcome = String(error); }); };
  const keptSends = () => [...secrets].filter(([name]) => name.startsWith("imsg.pendingSend")).map(([, value]) => (JSON.parse(value) as { bubble: Message }).bubble.sendState);

  const run: Record<Scenario, () => Promise<void>> = {
    async back() {
      own();
      reach("gone");
      setOnline(false);
      open();
      await until("the copy's list", () => list[0] === "from yesterday");
      expect(bar).toBe("offline");
      await seconds(30);
      write();
      await seconds(5);
      news("from today");
      reach("up");
      setOnline(true);
      // Long enough for three refusals a minute apart.
      await seconds(200);
      expect(state()).toEqual({ ...well, list: ["from today"], bar: null, sent: ["comma/outbox:enqueue"] });
      expect({ outcome, keptSends: keptSends() }).toEqual({ outcome: "sent", keptSends: [] });
    },
    async slowMini() {
      reach("gone");
      setOnline(false);
      open();
      await until("the copy's list", () => list[0] === "from yesterday");
      await seconds(100);
      news("from today");
      reach("up", "gone");
      setOnline(true);
      await seconds(8);
      expect(state()).toMatchObject({ ...well, list: ["from yesterday"], bar: "offline" });
      reach("up");
      await until("today's list", () => list[0] === "from today");
      expect(state()).toEqual({ ...well, list: ["from today"], bar: null, sent: [] });
    },
    async deadWifi() {
      own();
      reach("silent");
      open();
      await until("the copy's list", () => list[0] === "from yesterday");
      await until("the bar", () => bar === "offline", 15);
      await seconds(100);
      news("from today");
      reach("up", "gone");
      await until("today's list", () => list[0] === "from today");
      await seconds(150);
      expect(state()).toEqual({ ...well, list: ["from today"], bar: null, sent: [] });
    },
    async ownSession() {
      own();
      reach("gone");
      setOnline(false);
      open();
      await until("the copy's list", () => list[0] === "from yesterday");
      await seconds(90);
      news("from today");
      reach("up", "silent");
      setOnline(true);
      await until("today's list", () => list[0] === "from today");
      await seconds(150);
      expect(state()).toEqual({ ...well, list: ["from today"], bar: null, sent: [] });
    },
    async miniLater() {
      reach("up", "gone");
      open();
      await until("the copy's list", () => list[0] === "from yesterday");
      await seconds(240);
      expect(state()).toEqual({ ...well, list: ["from yesterday"], bar: "offline", sent: [] });
      news("from today");
      reach("up");
      await until("today's list", () => list[0] === "from today");
      expect(state()).toEqual({ ...well, list: ["from today"], bar: null, sent: [] });
    },
    async renewal() {
      tokenLasts = 60;
      open();
      await until("signed in", () => list[0] === "from yesterday" && bar === null);
      reach("gone");
      setOnline(false);
      await until("the bar", () => bar === "offline");
      await seconds(180);
      news("from today");
      reach("up");
      setOnline(true);
      await until("today's list", () => list[0] === "from today");
      await seconds(150);
      // The first connection still carries the old token. Convex refuses it and hangs up, and the client asks for a new one.
      expect(state()).toEqual({ ...well, list: ["from today"], bar: null, sent: [] });
    },
    async asleep() {
      tokenLasts = 60;
      open();
      await until("signed in", () => list[0] === "from yesterday" && bar === null);
      for (let night = 0; night < 3; night++) {
        await seconds(1 + night * 7);
        // Nothing runs meanwhile, as in sleep, so the token isn't renewed in time.
        for (const morning = real.now() + 65_000 / SPEED; real.now() < morning;);
        news(`from night ${night}`);
        await until("the new list", () => list[0] === `from night ${night}` && bar === null);
      }
      await seconds(60);
      expect(state()).toEqual({ ...well, list: ["from night 2"], bar: null, sent: [] });
    },
    async slowAnswers() {
      silent = true;
      open();
      await until("the copy's list", () => list[0] === "from yesterday");
      expect(bar, "a start is not old yet").toBeNull();
      await seconds(30);
      expect(state()).toEqual({ ...well, list: ["from yesterday"], bar: "behind", sent: [] });
      write();
      await until("the message", () => server.sent.length > 0, 3);
      expect(state()).toMatchObject({ bar: "behind", sent: ["comma/outbox:enqueue"] });
      silent = false;
      news("from today");
      await until("today's list", () => list[0] === "from today");
      await until("no bar", () => bar === null);
      expect(state()).toEqual({ ...well, list: ["from today"], bar: null, sent: ["comma/outbox:enqueue"] });
    },
    async refused() {
      own();
      server.sessionGone = true;
      reach("up", "gone");
      open();
      await until("a refused read", () => server.refusedReads > 0);
      await seconds(100);
      expect(copyKept(), "two refusals at most so far").toBe(true);
      await until("the erase", () => !copyKept());
      expect(Date.now() - server.refusedFirstAt).toBeGreaterThan(115_000);
      // A reload asks again, and is refused again.
      expect(secrets.get("comma.convex.ownSession")).toContain("own-0");
    },
  };
  test(SCENARIOS[scenario], run[scenario], 30_000);
}
