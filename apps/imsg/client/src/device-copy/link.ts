/** The page's end of the device copy: starts the worker, lends it the app's Convex connection, and holds its answers. */
import type { ConvexReactClient } from "convex/react";
import { makeFunctionReference } from "convex/server";

import { clearPlaintextSnapshots, forgetChatSnapshot, keepChatSnapshot } from "@/lib/chat-snapshot";
import { messageCopyKey } from "@/lib/desktop-shell";
import { isCaughtUp } from "@/lib/live-socket";
import { signIn } from "@/lib/sign-in";

import type { Act, Answer, CopyStatus, Question } from "./port";
import { joined, type FromWorker, type ToWorker } from "./wire";

export interface CopyLink {
  ask(question: Question): Promise<Answer>;
  act(act: Act): Promise<unknown>;
  follow(question: Question, onAnswer: (answer: Answer) => void): () => void;
  status(): CopyStatus;
  onStatus(run: () => void): () => void;
}

/** A page of the first fill is about a megabyte to parse, so typing gets a turn between them. */
const FILL_PAUSE_MS = 40;

/** What the copy is told of a failed read. It erases itself when refused often enough, and a missing sign-in is no refusal. */
const reasonOf = (error: unknown) => signIn.state() !== "answered" ? "Not signed in yet" : error instanceof Error ? error.message : String(error);

const IDLE: CopyStatus = { loaded: false, filled: false, caughtUp: false };

/** Null where the copy can't run: iOS, the fixture, and any browser, which has nowhere safe to keep a key. */
export async function startCopy(client: ConvexReactClient, WorkerClass = typeof Worker === "undefined" ? undefined : Worker): Promise<CopyLink | null> {
  const url = typeof document === "undefined" ? null : document.querySelector<HTMLMetaElement>('meta[name="comma-copy-worker"]')?.content;
  if (!url || !WorkerClass) return null;
  clearPlaintextSnapshots();
  const key = await messageCopyKey();
  if (typeof key === "string") return null;
  // Asked once; without it a browser short of space may drop the copy, which would then fill again.
  void navigator.storage?.persist?.().catch(() => false);
  const worker = new WorkerClass(url);
  const send = (message: ToWorker) => worker.postMessage(message);
  send({ type: "key", key });
  let next = 0;
  let status = IDLE;
  const listeners = new Set<() => void>();
  const waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  const follows = new Map<number, { onAnswer: (answer: Answer) => void; rows: Map<string, unknown> }>();
  const watches = new Map<number, { stop: () => void; tell: () => void }>();

  worker.onmessage = ({ data: message }: MessageEvent<FromWorker>) => {
    switch (message.type) {
      case "query":
      case "mutate": {
        const { id, name, args } = message;
        const done = message.type === "query" ? client.query(makeFunctionReference<"query">(name), args) : client.mutation(makeFunctionReference<"mutation">(name), args);
        const reply = (value: unknown) => send({ type: "value", id, value });
        done.then((value: unknown) => name === "comma/copy:fill" ? void setTimeout(reply, FILL_PAUSE_MS, value) : reply(value), (error: unknown) => send({ type: "error", id, message: reasonOf(error) }));
        return;
      }
      case "watch_log": {
        const watch = client.watchQuery(makeFunctionReference<"query">(message.name), message.args);
        const tell = () => {
          try {
            const value: unknown = watch.localQueryResult();
            if (value !== undefined) send({ type: "value", id: message.id, value });
          } catch (error) {
            send({ type: "error", id: message.id, message: reasonOf(error) });
          }
        };
        watches.set(message.id, { stop: watch.onUpdate(tell), tell });
        return tell();
      }
      case "unwatch":
        watches.get(message.id)?.stop();
        watches.delete(message.id);
        return;
      case "status":
        if (message.status.filled && !status.filled) keepChatSnapshot();
        status = message.status;
        for (const listener of listeners) listener();
        return;
      case "answer":
        if (follows.has(message.id)) return follows.get(message.id)!.onAnswer(message.answer);
        waiting.get(message.id)?.resolve(message.answer as never);
        waiting.delete(message.id);
        return;
      case "rows": {
        const follow = follows.get(message.id);
        if (!follow) return;
        for (const row of message.changed) follow.rows.set(row._id, row);
        if (follow.rows.size > message.ids.length) {
          const kept = new Set(message.ids);
          for (const id of [...follow.rows.keys()]) if (!kept.has(id)) follow.rows.delete(id);
        }
        return follow.onAnswer({ value: joined(message.ids.map((id) => follow.rows.get(id)), message.rest), complete: message.complete });
      }
      case "failed":
        waiting.get(message.id)?.reject(new Error(message.message));
        waiting.delete(message.id);
        return;
      case "erased":
        void forgetChatSnapshot();
        return;
      case "unavailable":
        console.warn(`[comma] no device copy: ${message.message}`);
        status = IDLE;
        for (const listener of listeners) listener();
    }
  };

  let connected = false;
  const connection = () => {
    const now = isCaughtUp(client.connectionState());
    if (now === connected) return;
    connected = now;
    send({ type: "connected", connected });
    // After a reconnect Convex only reports what changed; the copy has to hear that nothing did.
    if (connected) for (const { tell } of watches.values()) tell();
  };
  client.subscribeToConnectionState(connection);
  connection();

  const request = <T>(message: (id: number) => ToWorker) => new Promise<T>((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject });
    send(message(id));
  });
  return {
    ask: (question) => request<Answer>((id) => ({ type: "ask", id, question })),
    act: async (act) => (await request<Answer>((id) => ({ type: "act", id, act }))).value,
    follow: (question, onAnswer) => {
      const id = next++;
      follows.set(id, { onAnswer, rows: new Map() });
      send({ type: "follow", id, question });
      return () => {
        follows.delete(id);
        send({ type: "unfollow", id });
      };
    },
    status: () => status,
    onStatus: (run) => {
      listeners.add(run);
      return () => { listeners.delete(run); };
    },
  };
}
