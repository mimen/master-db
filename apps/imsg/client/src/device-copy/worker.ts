/**
 * Runs the device copy off the page's thread: its decryption, its writes and its searches never hold up typing or
 * scrolling. The page lends it the one Convex connection the app already has. Built by scripts/post-export.ts.
 */
import { createDeviceCopy } from "./index";
import { pageServer } from "./page-server";
import { openDatabase, webCipher, webStorage } from "./web-storage";
import { rowsOf, type FromWorker, type ToWorker } from "./wire";

const page = self as unknown as { postMessage(message: FromWorker): void; onmessage: ((event: MessageEvent<ToWorker>) => void) | null };

const { server, setConnected, value, error } = pageServer((message) => page.postMessage(message));
const follows = new Map<number, () => void>();

async function run(key: Uint8Array): Promise<void> {
  const db = await openDatabase();
  const storage = webStorage(db);
  const copy = createDeviceCopy({
    server,
    storage: {
      ...storage,
      // Said first: if the app quits in between, the copy is still there to erase itself again.
      clear: () => {
        page.postMessage({ type: "erased" });
        return storage.clear();
      },
    },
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
        return setConnected(message.connected);
      case "value":
        return value(message.id, message.value);
      case "error":
        return error(message.id, message.message);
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
        const sent = new Map<string, { row: unknown; text: string }>();
        follows.set(message.id, copy.follow(message.question, (answer) => {
          const split = rowsOf(answer.value);
          if (!split) return page.postMessage({ type: "answer", id: message.id, answer });
          const changed: { _id: string }[] = [];
          const ids = split.rows.map((row) => row._id);
          for (const row of split.rows) {
            const last = sent.get(row._id);
            // A line of a list that no change has touched is still the same object.
            if (last?.row === row) continue;
            const text = JSON.stringify(row);
            sent.set(row._id, { row, text });
            if (last?.text !== text) changed.push(row);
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
