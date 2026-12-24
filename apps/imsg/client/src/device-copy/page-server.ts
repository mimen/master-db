/** The worker's side of the app's one Convex connection: it asks the page, and the page answers (link.ts). */
import type { DeviceServer } from "./port";
import type { FromWorker } from "./wire";

export interface PageServer {
  server: DeviceServer;
  setConnected(connected: boolean): void;
  value(id: number, value: unknown): void;
  error(id: number, message: string): void;
}

export function pageServer(post: (message: FromWorker) => void): PageServer {
  let next = 0;
  let connected = false;
  const listeners = new Set<() => void>();
  const waiting = new Map<number, { type: "query" | "mutate"; resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const watches = new Map<number, { onValue: (value: unknown) => void; onError: (error: Error) => void }>();

  const call = (type: "query" | "mutate", name: string, args: Record<string, unknown>) => new Promise<unknown>((resolve, reject) => {
    const id = next++;
    waiting.set(id, { type, resolve, reject });
    post({ type, id, name, args });
  });

  return {
    server: {
      // Convex holds a read back until there is a connection; the copy would rather know and try again.
      query: (name, args) => connected ? call("query", name, args) : Promise.reject(new Error("Not connected")),
      mutate: (name, args) => call("mutate", name, args),
      watch: (name, args, onValue, onError) => {
        const id = next++;
        watches.set(id, { onValue, onError });
        post({ type: "watch_log", id, name, args });
        return () => {
          watches.delete(id);
          post({ type: "unwatch", id });
        };
      },
      connected: () => connected,
      onConnection: (run) => {
        listeners.add(run);
        return () => { listeners.delete(run); };
      },
    },
    setConnected(now) {
      connected = now;
      for (const listener of listeners) listener();
      if (connected) return;
      // A read can be asked again. What the user did can't: Convex keeps it and sends it when the connection is back,
      // so it is neither done nor refused until the server says so.
      for (const [id, { type, reject }] of [...waiting]) {
        if (type !== "query") continue;
        waiting.delete(id);
        reject(new Error("The connection dropped"));
      }
    },
    value(id, value) {
      waiting.get(id)?.resolve(value);
      waiting.delete(id);
      watches.get(id)?.onValue(value);
    },
    error(id, message) {
      const error = new Error(message);
      waiting.get(id)?.reject(error);
      waiting.delete(id);
      watches.get(id)?.onError(error);
    },
  };
}
