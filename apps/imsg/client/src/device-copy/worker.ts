/**
 * Runs the device copy off the page's thread: its decryption, its writes and its searches never hold up typing or
 * scrolling. The page lends it the one Convex connection the app already has. Built by scripts/post-export.ts.
 */
import { createDeviceCopy } from "./index";
import type { DeviceServer } from "./port";
import { openDatabase, webCipher, webStorage } from "./web-storage";
import { rowsOf, type FromWorker, type ToWorker } from "./wire";

const page = self as unknown as { postMessage(message: FromWorker): void; onmessage: ((event: MessageEvent<ToWorker>) => void) | null };

let next = 0;
let connected = false;
const listeners = new Set<() => void>();
const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
const watches = new Map<number, { onValue: (value: unknown) => void; onError: (error: Error) => void }>();

const call = (type: "query" | "mutate", name: string, args: Record<string, unknown>) => new Promise<unknown>((resolve, reject) => {
  const id = next++;
  waiting.set(id, { resolve, reject });
  page.postMessage({ type, id, name, args });
});

const server: DeviceServer = {
  // Convex holds a read back until there is a connection; the copy would rather know and try again.
  query: (name, args) => connected ? call("query", name, args) : Promise.reject(new Error("Not connected")),
  mutate: (name, args) => call("mutate", name, args),
  watch: (name, args, onValue, onError) => {
    const id = next++;
    watches.set(id, { onValue, onError });
    page.postMessage({ type: "watch", id, name, args });
    return () => {
      watches.delete(id);
      page.postMessage({ type: "unwatch", id });
    };
  },
  connected: () => connected,
  onConnection: (run) => {
    listeners.add(run);
    return () => { listeners.delete(run); };
  },
};

const follows = new Map<number, () => void>();

async function run(key: Uint8Array): Promise<void> {
  const db = await openDatabase();
  const copy = createDeviceCopy({
    server,
    storage: webStorage(db),
    cipher: await webCipher(key),
    now: Date.now,
    after: (ms, step) => {
      const timer = setTimeout(step, ms);
      return () => clearTimeout(timer);
    },
  });
  copy.onStatus(() => page.postMessage({ type: "status", status: copy.status() }));

  const receive = (message: ToWorker): void => {
    switch (message.type) {
      case "key":
        return;
      case "connected":
        connected = message.connected;
        for (const listener of listeners) listener();
        // A read the connection took down with it never answers.
        if (!connected) for (const [id, { reject }] of [...waiting]) { waiting.delete(id); reject(new Error("The connection dropped")); }
        return;
      case "value":
        waiting.get(message.id)?.resolve(message.value);
        waiting.delete(message.id);
        watches.get(message.id)?.onValue(message.value);
        return;
      case "error": {
        const error = new Error(message.message);
        waiting.get(message.id)?.reject(error);
        waiting.delete(message.id);
        watches.get(message.id)?.onError(error);
        return;
      }
      case "ask":
        copy.ask(message.question).then((answer) => page.postMessage({ type: "answer", id: message.id, answer }),
          (error: unknown) => page.postMessage({ type: "failed", id: message.id, message: String(error) }));
        return;
      case "act":
        copy.act(message.act).then((value) => page.postMessage({ type: "answer", id: message.id, answer: { value, complete: true } }),
          (error: unknown) => page.postMessage({ type: "failed", id: message.id, message: error instanceof Error ? error.message : String(error) }));
        return;
      case "follow": {
        // The page keeps a row it already has, so a list with one new message redraws one row.
        const sent = new Map<string, string>();
        follows.set(message.id, copy.follow(message.question, (answer) => {
          const split = rowsOf(answer.value);
          if (!split) return page.postMessage({ type: "answer", id: message.id, answer });
          const changed: { _id: string }[] = [];
          const ids = split.rows.map((row) => row._id);
          for (const row of split.rows) {
            const text = JSON.stringify(row);
            if (sent.get(row._id) === text) continue;
            sent.set(row._id, text);
            changed.push(row);
          }
          const kept = new Set(ids);
          for (const id of sent.keys()) if (!kept.has(id)) sent.delete(id);
          page.postMessage({ type: "rows", id: message.id, ids, changed, rest: split.rest, complete: answer.complete });
        }));
        return;
      }
      case "unfollow":
        follows.get(message.id)?.();
        follows.delete(message.id);
        return;
    }
  };
  for (const message of early.splice(0)) receive(message);
  page.onmessage = (event) => receive(event.data);
  await copy.start();
  page.postMessage({ type: "status", status: copy.status() });
}

const early: ToWorker[] = [];
page.onmessage = ({ data }) => {
  if (data.type !== "key") return void early.push(data);
  run(data.key).catch((error: unknown) => page.postMessage({ type: "unavailable", message: error instanceof Error ? error.message : String(error) }));
};
