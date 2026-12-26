import { describe, expect, test } from "bun:test";
import { BaseConvexClient } from "convex/browser";

import { CLOCK_JUMP_MS, isCaughtUp, liveWebSocket, RETRY_MS, SILENT_MS } from "./live-socket";

class FakeSocket {
  static all: FakeSocket[] = [];
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;
  sent: string[] = [];
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  close() { this.closed = true; }
  send(data: string) { this.sent.push(data); }
}

function world() {
  FakeSocket.all = [];
  let now = 1_000_000;
  let hidden = false;
  let tick = () => {};
  let back = () => {};
  let network = () => {};
  const log = { reconnects: 0, dropped: 0 };
  let signedIn = true;
  const Live = liveWebSocket(FakeSocket as unknown as typeof WebSocket, {
    now: () => now,
    hidden: () => hidden,
    every: (_, run) => { tick = run; },
    onReturn: (run) => { back = run; },
    onNetworkBack: (run) => { network = run; },
    reconnectNow: () => { log.reconnects++; },
    onDropped: () => { log.dropped++; },
    mayOpen: () => signedIn,
  });
  const seen: string[] = [];
  const connect = () => {
    const live = new Live("wss://convex.example/sync");
    live.onopen = () => seen.push("open");
    live.onmessage = (event) => seen.push(String(event.data));
    live.onclose = (event) => seen.push(`close ${event.code}`);
    return live;
  };
  return {
    log, seen, connect,
    sockets: () => FakeSocket.all,
    latest: () => FakeSocket.all.at(-1)!,
    hide: (value: boolean) => { hidden = value; },
    signIn: (value: boolean) => { signedIn = value; },
    /** Awake: the timer fires every second. */
    run: (ms: number) => { for (let t = 0; t < ms; t += RETRY_MS) { now += RETRY_MS; tick(); } },
    /** Asleep: the clock moves and nothing runs. */
    sleep: (ms: number) => { now += ms; },
    tick: () => tick(),
    back: () => back(),
    networkBack: () => network(),
    frame: (socket: FakeSocket, data = "ping") => socket.onmessage?.({ data }),
    settle: async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); },
  };
}

const opened = () => {
  const w = world();
  w.connect();
  w.latest().onopen?.(new Event("open"));
  w.frame(w.latest(), "first");
  return w;
};

describe("a connection that died while the machine slept", () => {
  test("is dropped on the first tick after a long sleep, and Convex reconnects at once", async () => {
    const w = opened();
    w.sleep(12 * 60 * 60_000);
    w.tick();
    await w.settle();
    expect(w.seen).toEqual(["open", "first", "close 1001"]);
    expect(w.latest().closed).toBe(true);
    expect(w.log).toEqual({ reconnects: 1, dropped: 1 });
  });

  test("is dropped even when a frame buffered before the sleep is handled first", async () => {
    const w = opened();
    w.sleep(60_000);
    w.frame(w.latest(), "buffered");
    await w.settle();
    expect(w.seen).toEqual(["open", "first", "close 1001"]);
  });

  test("after a short sleep, a buffered frame proves nothing: 20 s of silence decides", async () => {
    const w = opened();
    w.sleep(CLOCK_JUMP_MS + RETRY_MS);
    w.tick();
    w.frame(w.latest(), "buffered");
    w.run(SILENT_MS - CLOCK_JUMP_MS - 2 * RETRY_MS);
    expect(w.log.dropped).toBe(0);
    w.run(2 * RETRY_MS);
    expect(w.log.dropped).toBe(1);
  });

  test("is noticed when the window comes back, without a clock jump", () => {
    const w = opened();
    w.run(SILENT_MS + RETRY_MS);
    expect(w.log.dropped).toBe(0);
    w.back();
    expect(w.log.dropped).toBe(1);
  });

  test("is dropped when a lost network returns", () => {
    const w = opened();
    w.networkBack();
    expect(w.log.dropped).toBe(1);
  });
});

describe("a connection that is alive", () => {
  test("survives a return to the window while pings keep arriving", () => {
    const w = opened();
    for (let i = 0; i < 20; i++) {
      w.run(15_000);
      w.frame(w.latest());
      w.back();
    }
    expect(w.log.dropped).toBe(0);
  });

  test("survives a hidden page whose timers are throttled", () => {
    const w = opened();
    w.hide(true);
    for (let i = 0; i < 20; i++) {
      w.sleep(15_000);
      w.frame(w.latest());
      if (i % 4 === 3) w.tick();
    }
    w.hide(false);
    w.back();
    expect(w.log.dropped).toBe(0);
  });

  test("is left alone while its first answer is still downloading on a slow network", () => {
    const w = world();
    w.connect();
    w.latest().onopen?.(new Event("open"));
    w.back();
    w.run(SILENT_MS * 2);
    w.back();
    expect(w.log.dropped).toBe(0);
  });

  test("survives the clock being set back", () => {
    const w = opened();
    w.sleep(-24 * 60 * 60_000);
    w.back();
    for (let i = 0; i < 4; i++) { w.run(15_000); w.frame(w.latest()); }
    expect(w.log.dropped).toBe(0);
  });
});

describe("connecting", () => {
  test("tries again every second, keeping the oldest try and one fresh one", () => {
    const w = world();
    w.connect();
    w.run(5 * RETRY_MS);
    expect(w.sockets().length).toBe(6);
    expect(w.sockets().map((s) => s.closed)).toEqual([false, true, true, true, true, false]);
  });

  test("the first try to open wins and the others are closed", () => {
    const w = world();
    w.connect();
    w.run(2 * RETRY_MS);
    const [slow, , fresh] = w.sockets();
    slow!.onopen?.(new Event("open"));
    expect(fresh!.closed).toBe(true);
    expect(w.seen).toEqual(["open"]);
    w.run(3 * RETRY_MS);
    expect(w.sockets().length).toBe(3);
  });

  test("a refused try is not an outage Convex has to back off from", async () => {
    const w = world();
    w.connect();
    w.latest().onclose?.({ code: 1006, reason: "" });
    await w.settle();
    expect(w.seen).toEqual([]);
    w.run(RETRY_MS);
    expect(w.sockets().length).toBe(2);
  });

  test("slows down while the page is hidden", () => {
    const w = world();
    w.connect();
    w.hide(true);
    w.run(20 * RETRY_MS);
    expect(w.sockets().length).toBe(3);
  });

  test("a socket Convex replaced stops trying", async () => {
    const w = world();
    w.connect();
    const first = w.latest();
    w.connect();
    await w.settle();
    expect(first.closed).toBe(true);
    expect(w.seen).toEqual(["close 1000"]);
  });
});

test("a close from the server reaches Convex with its reason", async () => {
  const w = opened();
  w.latest().onclose?.({ code: 1011, reason: "InternalServerError" });
  await w.settle();
  expect(w.seen.at(-1)).toBe("close 1011");
  expect(w.log.dropped).toBe(0);
});

test("the Convex client reconnects at once on the browser's online signal, and counts retries until it has caught up", async () => {
  const listeners = new Map<string, () => void>();
  const real = Object.getOwnPropertyDescriptor(globalThis, "window");
  let tick = () => {};
  let now = 1_000_000;
  FakeSocket.all = [];
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    addEventListener: (type: string, run: () => void) => listeners.set(type, run),
    removeEventListener: () => {},
  } });
  try {
    const client = new BaseConvexClient("https://example-123.convex.cloud", () => {}, {
      unsavedChangesWarning: false,
      logger: false,
      webSocketConstructor: liveWebSocket(FakeSocket as unknown as typeof WebSocket, {
        now: () => now, hidden: () => false, every: (_, run) => { tick = run; }, onReturn: () => {}, onNetworkBack: () => {},
        reconnectNow: () => listeners.get("online")!(), onDropped: () => {},
      }),
    });
    const first = FakeSocket.all[0]!;
    first.onopen?.(new Event("open"));
    first.onmessage?.({ data: JSON.stringify({ type: "Ping" }) });
    expect(isCaughtUp(client.connectionState())).toBe(true);
    now += 60 * 60_000;
    tick();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    // No timer has run, so the new socket did not wait for a backoff.
    expect(FakeSocket.all.length).toBe(2);
    expect(isCaughtUp(client.connectionState())).toBe(false);
    FakeSocket.all[1]!.onopen?.(new Event("open"));
    expect(client.connectionState().isWebSocketConnected).toBe(true);
    expect(isCaughtUp(client.connectionState())).toBe(false);
    void client.close();
  } finally {
    if (real) Object.defineProperty(globalThis, "window", real);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("browserHost.reconnectNow does not consume the offline lost flag before real online fires (M1-9)", async () => {
  const { browserHost } = await import("./live-socket");
  const listeners = new Map<string, Array<() => void>>();
  const realWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const realDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener: (type: string, run: () => void) => {
        const list = listeners.get(type) ?? [];
        list.push(run);
        listeners.set(type, list);
      },
      dispatchEvent: (event: Event) => {
        for (const run of listeners.get(event.type) ?? []) run();
        return true;
      },
    },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { visibilityState: "visible", addEventListener: () => {} },
  });
  try {
    let networkBacks = 0;
    const host = browserHost(() => {});
    host.onNetworkBack(() => { networkBacks += 1; });
    for (const run of listeners.get("offline") ?? []) run();
    host.reconnectNow();
    expect(networkBacks).toBe(0);
    for (const run of listeners.get("online") ?? []) run();
    expect(networkBacks).toBe(1);
  } finally {
    if (realWindow) Object.defineProperty(globalThis, "window", realWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (realDocument) Object.defineProperty(globalThis, "document", realDocument);
    else Reflect.deleteProperty(globalThis, "document");
  }
});

describe("a page that has no sign-in yet", () => {
  test("opens its first connection, which Convex holds back itself, and no second one until it is signed in", () => {
    const w = world();
    w.signIn(false);
    w.connect();
    expect(w.sockets()).toHaveLength(1);
    // After a minute without a network Convex gives the first one up and asks for another.
    w.connect();
    w.run(5_000);
    w.networkBack();
    expect(w.sockets()).toHaveLength(1);
    w.signIn(true);
    w.run(RETRY_MS);
    expect(w.sockets()).toHaveLength(2);
    w.latest().onopen?.(new Event("open"));
    expect(w.seen).toEqual(["open"]);
  });
});
