/**
 * The only way a bench may open the live app. Milad's real conversations sit behind it, so every
 * mutation, action and non-GET request is dropped before it leaves the browser.
 */
import type { Browser, BrowserContext, BrowserContextOptions } from "@playwright/test";

export interface WriteGuard {
  /** Socket frames and requests that were dropped. */
  dropped: number;
  sockets: number;
  fixtureHits: number;
}

const guards = new WeakMap<BrowserContext, WriteGuard>();

export function isLoopback(url: string): boolean {
  return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
}

/** Convex frames that only read. Anything else, or anything unreadable, is dropped. */
const READS = new Set(["Connect", "Authenticate", "ModifyQuerySet", "Event"]);

export function isReadFrame(frame: string | Buffer): boolean {
  try {
    const parsed: unknown = JSON.parse(String(frame));
    return parsed !== null && typeof parsed === "object" && "type" in parsed && typeof parsed.type === "string" && READS.has(parsed.type);
  } catch {
    return false;
  }
}

/** A read-only context for `url`. Always drops mutations, actions, non-GETs, and `?session=1`, even over loopback proxies. */
export async function readOnlyContext(browser: Browser, _url: string, options: BrowserContextOptions = {}): Promise<BrowserContext> {
  // A service worker's requests go around `route`, so none may start.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options, serviceWorkers: "block" });
  const guard: WriteGuard = { dropped: 0, sockets: 0, fixtureHits: 0 };
  guards.set(context, guard);
  await context.route("**/*", (route) => {
    const request = route.request();
    const parsed = new URL(request.url());
    // The local visual fixture serves read queries over POST /__fixture/* without a WebSocket.
    if (isLoopback(request.url()) && parsed.pathname.startsWith("/__fixture/")) {
      guard.fixtureHits++;
      return route.continue();
    }
    // `?session=1` is a GET that mints a sign-in session.
    if (request.method() === "GET" && !request.url().includes("session=1")) return route.continue();
    guard.dropped++;
    return route.abort("blockedbyclient");
  });
  await context.routeWebSocket(/.*/, (page) => {
    guard.sockets++;
    const server = page.connectToServer();
    page.onMessage((frame) => {
      if (isReadFrame(frame)) server.send(frame);
      else guard.dropped++;
    });
  });
  return context;
}

/** Call once the page has loaded and before any input. A socket the guard never saw could write. */
export function assertGuarded(context: BrowserContext, url: string): void {
  const guard = guards.get(context);
  if (!guard) throw new Error("The write guard can't see this page's connection, so the bench stops here.");
  if (guard.sockets === 0 && !(isLoopback(url) && guard.fixtureHits > 0)) {
    throw new Error("The write guard can't see this page's connection, so the bench stops here.");
  }
}

/** For benches that settle, send or react: they run against a local fixture only. */
export function requireLoopback(url: string): string {
  if (!isLoopback(url)) throw new Error("This bench writes, so it only runs against a local fixture.");
  return url;
}
