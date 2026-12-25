/**
 * The socket the Convex client talks through on web. Convex waits 60 s before it calls a silent
 * connection dead, and backs off up to 16 s between tries, so a laptop waking from sleep showed an
 * old list for a minute. This one doubts the connection when the machine wakes, the window comes
 * back or the network returns, and until a connection opens it starts a new try every second.
 *
 * Convex still owns the protocol: a dropped connection reaches it as an ordinary close, and it
 * resends its queries and unfinished mutations on the next one.
 */
import type { ConnectionState } from "convex/browser";

/** Convex pings every 15 s when it has nothing else to say, so a longer silence is suspicious. */
export const SILENT_MS = 20_000;
export const RETRY_MS = 1_000;
const HIDDEN_RETRY_MS = 10_000;
/** The oldest try is left alone this long, so a slow network still gets through. */
const PATIENCE_MS = 10_000;
/** Timers stop while the machine sleeps, so one this late means it slept, or the page was throttled. */
export const CLOCK_JUMP_MS = 5_000;
/** Frames this soon after a doubt may have been waiting since before it, so they prove nothing. */
const BUFFERED_MS = 1_000;

export interface LiveSocketHost {
  /** Wall-clock time, which keeps counting through sleep. */
  now(): number;
  hidden(): boolean;
  every(ms: number, tick: () => void): void;
  /** Calls back when the window or page returns to the front. */
  onReturn(run: () => void): void;
  /** Calls back when a network the browser had lost is back. */
  onNetworkBack(run: () => void): void;
  /** Makes the Convex client reconnect now instead of backing off. */
  reconnectNow(): void;
  /** Runs when the app finds its connection dead. */
  onDropped(): void;
  /**
   * False while a new connection would go out without a sign-in. Convex holds its first one back until it has a token,
   * but after a minute without a network it gives that one up, and it doesn't hold back the next.
   */
  mayOpen?(): boolean;
}

type Handler<E> = ((event: E) => void) | null;

class LiveSocket {
  onopen: Handler<Event> = null;
  onclose: Handler<{ code: number; reason: string }> = null;
  onmessage: Handler<MessageEvent> = null;
  onerror: Handler<Event> = null;

  private open: WebSocket | null = null;
  private readonly tries = new Map<WebSocket, number>();
  private lastTryAt = 0;
  private lastHeardAt: number;
  /** Before its first frame a connection may just be slow, so only sleep counts against it. */
  private answered = false;
  /** When something made us doubt the connection. */
  private doubtedAt: number | null = null;
  private ended = false;

  constructor(
    private readonly url: string,
    private readonly Socket: typeof WebSocket,
    private readonly host: LiveSocketHost,
    /** Runs before a frame counts, because a frame can be handled before the first tick after sleep. */
    private readonly noticeSleep: () => void,
    private readonly first: boolean,
  ) {
    this.lastHeardAt = host.now();
    this.attempt();
  }

  send(data: string): void {
    if (!this.open) throw new Error("The connection is not open");
    this.open.send(data);
  }

  /** Reports the close at once: a dead connection never answers the closing handshake. */
  close(): void {
    this.end({ code: 1000, reason: "" });
  }

  end(event: { code: number; reason: string }): void {
    if (this.ended) return;
    this.ended = true;
    for (const socket of [...this.tries.keys(), ...(this.open ? [this.open] : [])]) abandon(socket);
    this.tries.clear();
    this.open = null;
    queueMicrotask(() => this.onclose?.(event));
  }

  /** The machine slept. A server hears nothing from a sleeping one and gives up on it. */
  slept(): void {
    if (this.open && this.silentFor() >= SILENT_MS) this.drop();
    else this.doubt();
  }

  doubt(): void {
    if (!this.open) return this.tick();
    this.doubtedAt ??= this.host.now();
    this.check();
  }

  /** The browser lost its network and got it back, so the old connection can't have survived. */
  networkBack(): void {
    if (this.open) this.drop();
    else this.attempt();
  }

  tick(): void {
    if (this.ended) return;
    if (this.open) return this.check();
    if (this.host.now() - this.lastTryAt >= (this.host.hidden() ? HIDDEN_RETRY_MS : RETRY_MS)) this.attempt();
  }

  private silentFor(): number {
    // A clock set back would otherwise look like a connection heard from in the future.
    this.lastHeardAt = Math.min(this.lastHeardAt, this.host.now());
    return this.host.now() - this.lastHeardAt;
  }

  private check(): void {
    if (this.doubtedAt !== null && this.answered && this.silentFor() >= SILENT_MS) this.drop();
  }

  private drop(): void {
    this.host.onDropped();
    this.end({ code: 1001, reason: "" });
    // After the close has reached Convex.
    queueMicrotask(() => queueMicrotask(() => this.host.reconnectNow()));
  }

  /** Two tries at most: the oldest, given time to get through, and a fresh one that finds a network that just came back. */
  private attempt(): void {
    if (this.ended || this.open || (!this.first && this.host.mayOpen?.() === false)) return;
    const now = this.host.now();
    this.lastTryAt = now;
    const [oldest, ...newer] = this.tries;
    for (const [socket] of newer) this.forget(socket);
    if (oldest && now - oldest[1] >= PATIENCE_MS) this.forget(oldest[0]);
    const socket = new this.Socket(this.url);
    this.tries.set(socket, now);
    socket.onopen = (event) => {
      if (this.ended || this.open) return abandon(socket);
      this.tries.delete(socket);
      for (const other of [...this.tries.keys()]) this.forget(other);
      this.open = socket;
      this.lastHeardAt = this.host.now();
      this.doubtedAt = null;
      this.onopen?.(event);
    };
    socket.onmessage = (event) => {
      if (this.open !== socket) return;
      this.noticeSleep();
      // Dropped just now: the next connection brings everything, this frame included.
      if (this.open !== socket) return;
      const now = this.host.now();
      if (this.doubtedAt === null || now - this.doubtedAt >= BUFFERED_MS) {
        this.lastHeardAt = now;
        this.doubtedAt = null;
      }
      this.answered = true;
      this.onmessage?.(event);
    };
    socket.onerror = (event) => {
      if (this.open === socket) this.onerror?.(event);
    };
    socket.onclose = ({ code, reason }) => {
      this.tries.delete(socket);
      if (this.open === socket) this.end({ code, reason });
    };
  }

  private forget(socket: WebSocket): void {
    this.tries.delete(socket);
    abandon(socket);
  }
}

function abandon(socket: WebSocket): void {
  socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
  socket.close();
}

/** A WebSocket constructor for the Convex client. `Socket` makes the real connections. */
export function liveWebSocket(Socket: typeof WebSocket, host: LiveSocketHost): typeof WebSocket {
  let current: LiveSocket | null = null;
  let lastTick = host.now();
  const noticeSleep = () => {
    const late = host.now() - lastTick;
    lastTick = host.now();
    if (late >= CLOCK_JUMP_MS) current?.slept();
  };
  host.onReturn(() => current?.doubt());
  host.onNetworkBack(() => current?.networkBack());
  host.every(RETRY_MS, () => {
    noticeSleep();
    current?.tick();
  });
  return function (url: string | URL) {
    // Convex leaves a socket it gave up on while connecting to open later; this one must not keep trying.
    current?.close();
    // A hidden page's timers are throttled while its frames still arrive, so there a late tick isn't sleep.
    current = new LiveSocket(String(url), Socket, host, () => { if (!host.hidden()) noticeSleep(); }, current === null);
    return current;
  } as unknown as typeof WebSocket;
}

export function browserHost(onDropped: () => void): LiveSocketHost {
  let lost = false;
  let poking = false;
  return {
    now: Date.now,
    hidden: () => document.visibilityState === "hidden",
    every: (ms, tick) => void setInterval(tick, ms),
    onReturn: (run) => {
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") run(); });
      window.addEventListener("focus", run);
      window.addEventListener("pageshow", run);
    },
    onNetworkBack: (run) => {
      window.addEventListener("offline", () => { lost = true; });
      window.addEventListener("online", () => {
        if (poking || !lost) return;
        lost = false;
        run();
      });
    },
    // The Convex client's one public way to skip its backoff is the browser's own signal.
    reconnectNow: () => {
      poking = true;
      try { window.dispatchEvent(new Event("online")); } finally { poking = false; }
    },
    onDropped,
  };
}

/** Connected, and every query has answered since the last reconnect: Convex counts retries until then. */
export function isCaughtUp({ isWebSocketConnected, connectionRetries }: Pick<ConnectionState, "isWebSocketConnected" | "connectionRetries">): boolean {
  return isWebSocketConnected && connectionRetries === 0;
}
