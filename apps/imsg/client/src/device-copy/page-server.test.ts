import { expect, test } from "bun:test";
import { BaseConvexClient } from "convex/browser";

import { pageServer } from "./page-server";
import type { FromWorker } from "./wire";

const settledState = async (promise: Promise<unknown>) => {
  let state = "waiting";
  promise.then(() => { state = "done"; }, () => { state = "failed"; });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  return () => state;
};

test("a connection that drops fails a read, but not something the user did", async () => {
  const asked: FromWorker[] = [];
  const page = pageServer((message) => asked.push(message));
  page.setConnected(true);
  const read = await settledState(page.server.query("comma/copy:follow", {}));
  const settle = await settledState(page.server.mutate("comma/triage:settle", { conversationId: "c" }));
  page.setConnected(false);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  expect([read(), settle()]).toEqual(["failed", "waiting"]);
  page.setConnected(true);
  const sent = asked.find((message) => message.type === "mutate")!;
  page.value((sent as { id: number }).id, null);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  expect(settle()).toBe("done");
  expect(asked.filter((message) => message.type === "mutate")).toHaveLength(1);
});

test("Convex itself sends an unanswered mutation again after a reconnect, which is why it must not be called failed", async () => {
  class Socket {
    static all: Socket[] = [];
    onopen: ((event: Event) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    sent: { type: string; udfPath?: string; requestId?: number }[] = [];
    constructor() { Socket.all.push(this); }
    send(data: string) { this.sent.push(JSON.parse(data) as never); }
    close() {}
  }
  const client = new BaseConvexClient("https://example-123.convex.cloud", () => {}, { unsavedChangesWarning: false, logger: false, webSocketConstructor: Socket as unknown as typeof WebSocket });
  Socket.all[0]!.onopen?.(new Event("open"));
  void client.mutation("comma/triage:settle", { conversationId: "c" }).catch(() => {});
  const mutations = (socket: Socket) => socket.sent.filter(({ type }) => type === "Mutation").map(({ udfPath, requestId }) => ({ udfPath, requestId }));
  const first = mutations(Socket.all[0]!);
  expect(first).toHaveLength(1);
  Socket.all[0]!.onclose?.({ code: 1001, reason: "" });
  for (let i = 0; i < 60 && Socket.all.length < 2; i++) await Bun.sleep(50);
  Socket.all[1]!.onopen?.(new Event("open"));
  expect(mutations(Socket.all[1]!)).toEqual(first);
  void client.close();
});
