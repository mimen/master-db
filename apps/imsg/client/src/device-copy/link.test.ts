/** What the page tells the copy's worker about a read that failed. */
import { afterEach, expect, test } from "bun:test";
import type { ConvexReactClient } from "convex/react";
import { resetSignInForTests, signIn } from "@/lib/sign-in";
import { startCopy } from "./link";
import type { FromWorker, ToWorker } from "./wire";

const replaced = new Map<string, PropertyDescriptor | undefined>();
function replaceGlobal(name: string, value: unknown): void {
  if (!replaced.has(name)) replaced.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
afterEach(() => {
  for (const [name, was] of replaced) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
  replaced.clear();
  resetSignInForTests();
});

test("a read refused before anyone has answered the sign-in is not passed on as a refusal, and one after it is", async () => {
  resetSignInForTests();
  replaceGlobal("window", { __TAURI__: { core: { invoke: async () => btoa("k".repeat(32)) } }, localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } });
  replaceGlobal("document", { querySelector: () => ({ content: "/copy-worker.js" }) });
  let handle!: PageWorker;
  const told: string[] = [];
  class PageWorker {
    onmessage: ((event: { data: FromWorker }) => void) | null = null;
    constructor() { handle = this; }
    postMessage(message: ToWorker) { if (message.type === "error") told.push(message.message); }
  }
  // Convex says the same to a read without a sign-in as to one by somebody who may not read.
  const refusal = new Error("[CONVEX Q(comma/copy:follow)] Server Error Uncaught ConvexError: Unauthorized");
  const client = {
    query: async () => { throw refusal; },
    watchQuery: () => ({ localQueryResult: () => { throw refusal; }, onUpdate: () => () => undefined }),
    connectionState: () => ({ isWebSocketConnected: true, connectionRetries: 0 }),
    subscribeToConnectionState: () => () => undefined,
  } as unknown as ConvexReactClient;
  await startCopy(client, PageWorker as unknown as typeof Worker);
  const ask = async () => {
    told.length = 0;
    handle.onmessage!({ data: { type: "query", id: 1, name: "comma/copy:follow", args: {} } });
    handle.onmessage!({ data: { type: "watch_log", id: 2, name: "comma/copy:follow", args: {} } });
    await new Promise((resolve) => setTimeout(resolve, 5));
    return [...told];
  };

  for (const state of ["asking", "unreachable"] as const) {
    signIn.set(state);
    for (const message of await ask()) expect(message).not.toMatch(/unauthorized/i);
    expect(told).toHaveLength(2);
  }
  signIn.set("answered");
  for (const message of await ask()) expect(message).toMatch(/unauthorized/i);
  expect(told).toHaveLength(2);
});
