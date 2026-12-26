/** The page, its worker and one made-up IndexedDB together: what is left on the disk after the copy erases itself. */
import { afterEach, expect, mock, test } from "bun:test";
import type { ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { ChatSummary } from "@shared/types";
import { SHARDS } from "../../../../../convex/comma/followed";
import { saveChatSnapshot } from "@/lib/chat-snapshot";
import { startCopy } from "./link";
import { openDatabase, webCipher, webSecrets, webStorage } from "./web-storage";
import type { FromWorker, ToWorker } from "./wire";

// Nothing left readable by an earlier version. Without this, the stand-in of whichever test file ran before is still here.
mock.module("@react-native-async-storage/async-storage", () => ({ default: { getItem: async () => null, setItem: async () => undefined, removeItem: async () => undefined, getAllKeys: async () => [] } }));

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i);

/** Enough of IndexedDB for the copy. Like the real one, it won't delete a database someone has open. */
function fakeIndexedDb() {
  const disk = new Map<string, Map<string, Map<string, unknown>>>();
  const connections = new Map<string, number>();
  type Request = { result?: unknown; error: null; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void; onblocked?: () => void };
  const connect = (name: string) => ({
    objectStoreNames: { contains: (store: string) => disk.get(name)!.has(store) },
    createObjectStore: (store: string) => { disk.get(name)!.set(store, new Map()); },
    transaction: () => {
      const transaction = { oncomplete: undefined as (() => void) | undefined, onabort: undefined as (() => void) | undefined, error: null, abort: () => { over = true; queueMicrotask(() => transaction.onabort?.()); }, objectStore: (store: string) => {
        const rows = disk.get(name)!.get(store);
        if (!rows) throw new Error(`no object store ${store}`);
        const run = (step: () => unknown) => {
          const request: Request = { error: null };
          waiting++;
          queueMicrotask(() => {
            request.result = step();
            request.onsuccess?.();
            waiting--;
            settle();
          });
          return request;
        };
        return {
          get: (key: string) => run(() => rows.get(key)),
          getAll: () => run(() => [...rows.values()]),
          getAllKeys: () => run(() => [...rows.keys()]),
          put: (value: unknown, key: string) => run(() => rows.set(key, value)),
          delete: (key: string) => run(() => rows.delete(key)),
          clear: () => run(() => rows.clear()),
        };
      } };
      let waiting = 0;
      let over = false;
      const settle = () => queueMicrotask(() => {
        if (over || waiting > 0) return;
        over = true;
        transaction.oncomplete?.();
      });
      return transaction;
    },
  });
  return {
    disk,
    api: {
      open: (name: string) => {
        const request: Request = { error: null };
        queueMicrotask(() => {
          const isNew = !disk.has(name);
          if (isNew) disk.set(name, new Map());
          connections.set(name, (connections.get(name) ?? 0) + 1);
          request.result = connect(name);
          if (isNew) request.onupgradeneeded?.();
          request.onsuccess?.();
        });
        return request;
      },
      deleteDatabase: (name: string) => {
        const request: Request = { error: null };
        queueMicrotask(() => {
          if (connections.get(name)) return request.onblocked?.();
          disk.delete(name);
          request.onsuccess?.();
        });
        return request;
      },
    },
  };
}

function fakeServer() {
  let version = 1;
  const watching = new Set<() => void>();
  const follow = () => ({ version, place: Array<number>(SHARDS).fill(0), rows: [], urls: {}, more: false, refill: false });
  const client = {
    query: async (reference: FunctionReference<"query">) => getFunctionName(reference) === "comma/copy:fill" ? { rows: [], urls: {}, cursor: "", done: true } : follow(),
    watchQuery: () => ({ localQueryResult: follow, onUpdate: (run: () => void) => { watching.add(run); return () => { watching.delete(run); }; } }),
    connectionState: () => ({ isWebSocketConnected: true, connectionRetries: 0 }),
    subscribeToConnectionState: () => () => undefined,
  } as unknown as ConvexReactClient;
  return { client, raiseVersion: () => { version++; for (const run of [...watching]) run(); } };
}

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  if (!done()) throw new Error("it never happened");
}

const replaced = new Map<string, PropertyDescriptor | undefined>();
function replaceGlobal(name: string, value: unknown): void {
  if (!replaced.has(name)) replaced.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

afterEach(() => {
  for (const [name, was] of replaced) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
  replaced.clear();
});

const LIST = "imsg.chatSnapshot.v1";
const DRAFTS = "imsg.drafts.v2";
const WAITING = "imsg.pendingSend.v1:key-1";
const list = (name: string) => [{ displayName: name }] as unknown as ChatSummary[];

test("raising the copy version erases the saved list with the messages, and keeps unsent drafts", async () => {
  const { disk, api } = fakeIndexedDb();
  replaceGlobal("indexedDB", api);
  replaceGlobal("window", { __TAURI__: { core: { invoke: async () => btoa(String.fromCharCode(...KEY)) } }, localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } });
  replaceGlobal("document", { querySelector: () => ({ content: "/copy-worker.js" }) });

  // The worker's own global, and the page's handle on it.
  const scope: { onmessage: ((event: { data: ToWorker }) => void) | null; postMessage(message: FromWorker): void } = {
    onmessage: null,
    postMessage: (message) => { queueMicrotask(() => handle?.receive(message)); },
  };
  let handle: PageWorker | null = null;
  const justBefore = list("just before");
  let erasures = 0;
  /** What the worker itself said, status by status. */
  const statuses: boolean[] = [];
  class PageWorker {
    onmessage: ((event: { data: FromWorker }) => void) | null = null;
    constructor() { handle = this; }
    postMessage(message: ToWorker) { queueMicrotask(() => scope.onmessage?.({ data: message })); }
    receive(message: FromWorker) {
      if (message.type === "status") statuses.push(message.status.filled);
      // The list changes on screen just before the page hears of the erase, and again just after.
      if (message.type === "erased") saveChatSnapshot(justBefore);
      this.onmessage?.({ data: message });
      if (message.type !== "erased") return;
      erasures++;
      // From the moment it knows it has to go until it has filled again, the copy calls itself not filled.
      this.onmessage?.({ data: { type: "status", status: { loaded: true, filled: false, caughtUp: false } } });
      expect(statuses[statuses.length - 1]).toBe(false);
      saveChatSnapshot(list("just after"));
    }
  }
  const realSelf = globalThis.self;
  replaceGlobal("self", scope);
  await import("./worker");
  replaceGlobal("self", realSelf);

  const items = webSecrets(await openDatabase(), await webCipher(KEY));
  await items.setItem(DRAFTS, "an unsent draft");
  await items.setItem(WAITING, "a waiting send");

  const server = fakeServer();
  const link = await startCopy(server.client, PageWorker as unknown as typeof Worker);
  await until(() => link!.status().caughtUp);
  const saved = disk.get("comma-copy")!.get("secrets")!;
  saveChatSnapshot(list("as last shown"));
  await until(() => saved.has(LIST));
  const filled = disk.get("comma-copy")!.get("meta")!.get("meta");

  server.raiseVersion();
  await until(() => link!.status().caughtUp && disk.get("comma-copy")!.get("meta")!.get("meta") !== filled);
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(saved.has(LIST)).toBe(false);
  expect(erasures).toBe(1);
  expect(await items.getItem(DRAFTS)).toBe("an unsent draft");
  expect(await items.getItem(WAITING)).toBe("a waiting send");

  // It has filled again, so the server still answers this device, and the next list is kept, though its rows are the last saved.
  saveChatSnapshot(justBefore);
  await until(() => saved.has(LIST));
  expect(await items.getItem(LIST)).toContain("just before");

  // The same rows again write nothing, and a changed one does.
  saved.delete(LIST);
  saveChatSnapshot([...justBefore]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(saved.has(LIST)).toBe(false);
  saveChatSnapshot(list("after it filled again"));
  await until(() => saved.has(LIST));
  expect(JSON.parse((await items.getItem(LIST))!)).toMatchObject({ chats: [{ displayName: "after it filled again" }] });
});

test("the saved list goes in the same write as the copy, so quitting in between can't leave it", async () => {
  replaceGlobal("indexedDB", fakeIndexedDb().api);
  const db = await openDatabase();
  const items = webSecrets(db, await webCipher(KEY));
  for (const name of [LIST, DRAFTS, WAITING]) await items.setItem(name, name);
  const storage = webStorage(db);
  await storage.commit([{ store: "messages", key: "a conversation", value: new Uint8Array([1]) }]);
  await storage.clear();
  expect(await storage.entries("messages")).toEqual([]);
  expect((await items.getAllKeys()).sort()).toEqual([DRAFTS, WAITING]);
});
