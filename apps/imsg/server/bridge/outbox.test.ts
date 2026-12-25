import { expect, spyOn, test } from "bun:test";
import type { ConvexClient } from "convex/browser";
import { ChatCommands } from "../commands";
import { ContactBook } from "../contacts";
import { FakeBlueBubbles } from "../bluebubbles-fake";
import { imessageHandlers } from "./commands";
import { createAiHandlers } from "./commands/ai";
import type { LeaseTimers } from "./commands/lease";
import type { AiHandlers, HandlerMap, IMessageHandlers } from "./commands/types";
import { OverlayDb } from "../db";
import { FakeIngest } from "./fake-ingest";
import { MessageWriter } from "./live";
import { aiLane, imessageLane, OutboxBridge, type OutboxRow } from "./outbox";

const unavailable = { ok: false as const, error: "not implemented" };
const aiDefaults = createAiHandlers({ ai: {
  replySuggestions: async () => unavailable, identify: async () => unavailable, recordSuggestionFeedback: () => unavailable,
  recordReactionFeedback: () => {}, clearSuggestionLearning: () => { throw new Error("not implemented"); },
} });

const CHAT = "iMessage;-;+15550001111";

/** A ConvexClient stand-in whose lane subscriptions fire on demand. */
function fakeClient() {
  const subscriptions = new Map<string, (rows: OutboxRow[]) => void>();
  const client = {
    onUpdate: (_ref: unknown, args: { lane: string }, callback: (rows: OutboxRow[]) => void) => {
      subscriptions.set(args.lane, callback);
      return () => { subscriptions.delete(args.lane); };
    },
    close: () => Promise.resolve(),
  } as unknown as ConvexClient;
  return { client, fire: (rows: OutboxRow[]) => { for (const push of subscriptions.values()) push(rows); }, lanes: () => [...subscriptions.keys()] };
}

function harness(now = 1_000) {
  const bb = new FakeBlueBubbles({ chats: [{ guid: CHAT, participants: [{ address: "+15550001111" }],
    messages: [{ guid: "m1", originalROWID: 1, text: "hello", dateCreated: 500 }] }] });
  const db = new OverlayDb(":memory:");
  const ingest = new FakeIngest();
  const contacts = new ContactBook(bb);
  const commands = new ChatCommands(bb, contacts);
  const writer = new MessageWriter({ bb, db, ingest });
  writer.conversationIds.set(CHAT, ingest.id);
  const { client, fire, lanes } = fakeClient();
  const start = ({ handlers = {}, leaseTimers }: { handlers?: Partial<HandlerMap>; leaseTimers?: LeaseTimers } = {}) => new OutboxBridge({
    config: { convexCloudUrl: "https://convex.test", commaBridgeSecret: "test" },
    ingest, client, now: () => now, leaseTimers, lanes: [
      imessageLane({ writer, commands, handlers: { ...imessageHandlers, ...handlers } as IMessageHandlers }),
      aiLane({ ingest, handlers: { ...aiDefaults, ...handlers } as AiHandlers }),
    ],
  });
  return { bb, db, ingest, writer, start, fire, lanes, setNow: (value: number) => { now = value; } };
}

function row(clientKey: string, payload: OutboxRow["payload"], now = 1_000): OutboxRow {
  return {
    _id: `row-${clientKey}`, _creationTime: now, clientKey, conversationId: "conversation-test",
    route: { platform: "imessage", chatGuid: CHAT }, payload, claimToken: `claim-${clientKey}`, status: "claimed", attempts: 1, leaseUntil: now + 60_000, createdAt: now, updatedAt: now,
  } as OutboxRow;
}

const completions = (ingest: FakeIngest) =>
  ingest.calls.filter((call) => call.kind === "complete").map((call) => call.body);

test("a send runs once with the clientKey as BlueBubbles' tempGuid and completes as sent", async () => {
  const h = harness();
  await h.writer.refreshChats();
  h.ingest.outboxRows.push(row("k1", { kind: "send", text: "hi there" }));
  const bridge = h.start();
  try {
    await bridge.flush();
    expect(h.bb.sentTexts).toEqual([{ chatGuid: CHAT, message: "hi there" }]);
    const [done] = completions(h.ingest);
    expect(done).toMatchObject({ clientKey: "k1", status: "sent" });
    expect(typeof done?.resultGuid).toBe("string");
    expect(done).toMatchObject({ claimToken: "claim-k1", result: { kind: "send", message: { text: "hi there", chatGuid: CHAT, attachments: [], reactions: [], mentions: [] } } });
  } finally { bridge.stop(); }
});

test("a clean BlueBubbles error completes as failed", async () => {
  const h = harness();
  await h.writer.refreshChats();
  h.bb.sendText = () => Promise.resolve({ ok: false, error: "BB 500" });
  h.ingest.outboxRows.push(row("k1", { kind: "send", text: "hi" }));
  const bridge = h.start();
  try {
    await bridge.flush();
    expect(completions(h.ingest)).toEqual([expect.objectContaining({ clientKey: "k1", status: "failed" })]);
  } finally { bridge.stop(); }
});

test("a transport error mid-send completes as unknown and is never retried", async () => {
  const h = harness();
  await h.writer.refreshChats();
  let attempts = 0;
  h.bb.sendText = () => { attempts++; return Promise.reject(new Error("socket hang up")); };
  h.ingest.outboxRows.push(row("k1", { kind: "send", text: "hi" }));
  const bridge = h.start();
  try {
    await bridge.flush();
    expect(attempts).toBe(1);
    expect(completions(h.ingest)).toEqual([expect.objectContaining({ clientKey: "k1", status: "unknown" })]);
  } finally { bridge.stop(); }
});

test("a triage command queued before Convex applied it fails instead of reaching BlueBubbles", async () => {
  const h = harness();
  await h.writer.refreshChats();
  h.ingest.outboxRows.push(row("p1", { kind: "pin", value: true }));
  const bridge = h.start();
  try {
    await bridge.flush();
    expect(completions(h.ingest)).toEqual([expect.objectContaining({ clientKey: "p1", status: "failed",
      error: "Convex applies this command; the Mini never executes it" })]);
  } finally { bridge.stop(); }
});

test("an expired lease is skipped rather than executed", async () => {
  const h = harness(100_000);
  await h.writer.refreshChats();
  h.ingest.outboxRows.push(row("old", { kind: "send", text: "stale" }, 1_000));
  const bridge = h.start();
  try {
    await bridge.flush();
    expect(h.bb.sentTexts).toEqual([]);
    expect(completions(h.ingest)).toEqual([]);
  } finally { bridge.stop(); }
});

test("a disabled bridge does not subscribe or claim", async () => {
  const h = harness();
  const bridge = new OutboxBridge({
    config: { convexCloudUrl: null, commaBridgeSecret: "test" }, ingest: h.ingest,
    lanes: [imessageLane({ writer: h.writer, commands: new ChatCommands(h.bb, new ContactBook(h.bb)), handlers: imessageHandlers })],
  });
  try {
    await bridge.flush();
    expect(h.ingest.calls).toEqual([]);
  } finally { bridge.stop(); }
});


function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
function leaseClock() {
  let callback: (() => void) | null = null;
  let stopped = false;
  const timers: LeaseTimers = {
    setInterval: (tick, ms) => {
      expect(ms).toBe(20_000);
      callback = tick;
      return { unref: () => {} } as ReturnType<typeof setInterval>;
    },
    clearInterval: () => { callback = null; stopped = true; },
  };
  return { timers, tick: () => callback?.(), stopped: () => stopped };
}

test("a send goes through the route Convex stamped, not one the Mini picks", async () => {
  const h = harness();
  await h.writer.refreshChats();
  const sms = "SMS;-;+15550001111";
  h.ingest.outboxRows.push({ ...row("k1", { kind: "send", text: "by sms" }), route: { platform: "imessage", chatGuid: sms } });
  const bridge = h.start();
  try {
    await bridge.flush();
    expect(h.bb.sentTexts).toEqual([{ chatGuid: sms, message: "by sms" }]);
  } finally { bridge.stop(); }
});

test("a conversation command without a route fails without touching BlueBubbles", async () => {
  const h = harness();
  const command = row("k1", { kind: "send", text: "hi" });
  delete command.route;
  h.ingest.outboxRows.push(command);
  const bridge = h.start();
  try {
    await bridge.flush();
    expect(completions(h.ingest)).toEqual([{ clientKey: "k1", claimToken: "claim-k1", status: "failed", error: "Command has no route" }]);
    expect(h.bb.sentTexts).toEqual([]);
  } finally { bridge.stop(); }
});

test("both global kinds skip conversation resolution, and stubs fail cleanly", async () => {
  const h = harness();
  for (const payload of [{ kind: "createChat", addresses: ["one"], text: "hi" }, { kind: "clearSuggestionLearning" }] as const) {
    const command = row(payload.kind, { ...payload, ...(payload.kind === "createChat" ? { addresses: ["one"] } : {}) } as OutboxRow["payload"]);
    delete command.conversationId;
    delete command.route;
    h.ingest.outboxRows.push(command);
  }
  const bridge = h.start({ handlers: { createChat: { execute: async () => { throw new Error("not implemented"); } } } });
  try {
    await bridge.flush();
    expect(completions(h.ingest)).toEqual([
      { clientKey: "createChat", claimToken: "claim-createChat", status: "failed", error: "not implemented" },
      { clientKey: "clearSuggestionLearning", claimToken: "claim-clearSuggestionLearning", status: "failed", error: "not implemented" },
    ]);
    expect(h.bb.sentTexts).toEqual([]);
  } finally { bridge.stop(); }
});

test("global handler receives a null conversation and returns its typed result", async () => {
  const h = harness();
  const command = row("global", { kind: "clearSuggestionLearning" });
  delete command.conversationId;
  delete command.route;
  h.ingest.outboxRows.push(command);
  const bridge = h.start({ handlers: { clearSuggestionLearning: { execute: async (ctx) => {
    expect(ctx.conversationId).toBeNull();
    return { kind: "clearSuggestionLearning", ok: true };
  } } } });
  try {
    await bridge.flush();
    expect(completions(h.ingest)[0]).toMatchObject({ status: "sent", result: { kind: "clearSuggestionLearning", ok: true } });
  } finally { bridge.stop(); }
});

test("non-global commands with no conversation fail before dispatch", async () => {
  const h = harness();
  const command = row("bad", { kind: "send", text: "hi" });
  delete command.conversationId;
  delete command.route;
  h.ingest.outboxRows.push(command);
  const bridge = h.start();
  try {
    await bridge.flush();
    expect(h.bb.sentTexts).toEqual([]);
    expect(completions(h.ingest)[0]).toMatchObject({ status: "failed", error: "Command requires a conversation" });
  } finally { bridge.stop(); }
});

test("receipt retry retains the result and claim token without replaying the side effect", async () => {
  const h = harness();
  await h.writer.refreshChats();
  h.ingest.outboxRows.push(row("receipt", { kind: "send", text: "once" }));
  h.ingest.fail = "complete";
  const bridge = h.start();
  try {
    await bridge.flush();
    const first = completions(h.ingest)[0];
    expect(bridge.inFlight).toBe(1);
    h.ingest.fail = null;
    await bridge.flush();
    expect(h.bb.sentTexts).toHaveLength(1);
    expect(completions(h.ingest)).toEqual([first, first]);
    expect(bridge.inFlight).toBe(0);
  } finally { bridge.stop(); }
});

test("long-running handlers renew with their claim token and claim the next job only after completion", async () => {
  const h = harness();
  const clock = leaseClock();
  const entered = deferred(); const release = deferred();
  h.ingest.outboxRows.push(row("long", { kind: "identify" }), row("next", { kind: "clearSuggestionLearning" }));
  const bridge = h.start({ leaseTimers: clock.timers, handlers: { identify: { longRunning: true, execute: async () => {
    entered.resolve(); await release.promise;
    return { kind: "identify", contact: { name: "Alex", confidence: "high", reasoning: "test" } };
  } } } });
  try {
    const flush = bridge.flush(); await entered.promise;
    expect(h.ingest.outboxRows).toHaveLength(1);
    h.setNow(21_000); clock.tick(); await Bun.sleep(0);
    expect(h.ingest.calls.find((call) => call.kind === "renew")?.body).toEqual({ clientKey: "long", claimToken: "claim-long", now: 21_000, leaseMs: 60_000 });
    release.resolve(); await flush;
    expect(completions(h.ingest)[0]).toMatchObject({ status: "sent", result: { kind: "identify" } });
    expect(clock.stopped()).toBe(true);
    expect(h.ingest.calls.filter((call) => call.kind === "claim").every((call) => call.body.limit === 1)).toBe(true);
  } finally { release.resolve(); bridge.stop(); }
});

test("a handler can opt into renewal dynamically; renewal failure aborts and records unknown", async () => {
  const h = harness();
  const clock = leaseClock();
  const entered = deferred(); const release = deferred();
  h.ingest.fail = "renew";
  h.ingest.outboxRows.push(row("lease-lost", { kind: "identify" }));
  const bridge = h.start({ leaseTimers: clock.timers, handlers: { identify: { execute: async (ctx) => ctx.withLeaseRenewal(async () => {
    entered.resolve(); await release.promise;
    expect(ctx.signal.aborted).toBe(true);
    return { kind: "identify", contact: { name: null, confidence: "low", reasoning: "test" } };
  }) } } });
  try {
    const flush = bridge.flush(); await entered.promise;
    clock.tick(); await Bun.sleep(0);
    release.resolve(); await flush;
    expect(completions(h.ingest)[0]).toMatchObject({ status: "unknown", error: expect.stringContaining("lease renewal failed") });
  } finally { release.resolve(); bridge.stop(); }
});

test("schedule and editScheduled return the persisted scheduler rows", async () => {
  const h = harness();
  await h.writer.refreshChats();
  const sendAt = Date.now() + 60_000;
  h.ingest.outboxRows.push(row("schedule", { kind: "schedule", text: " later ", sendAt }));
  const bridge = h.start();
  try {
    await bridge.flush();
    expect(completions(h.ingest)[0]).toMatchObject({ result: { kind: "schedule", scheduled: { id: 1, chatGuid: CHAT, text: "later", sendAt, status: "pending", error: null, sentAt: null } } });
    h.ingest.outboxRows.push(row("edit", { kind: "editScheduled", bbId: 1, text: "updated", sendAt: sendAt + 1000 }));
    h.fire(h.ingest.outboxRows); await bridge.flush();
    expect(completions(h.ingest)[1]).toMatchObject({ result: { kind: "editScheduled", scheduled: { id: 1, text: "updated", sendAt: sendAt + 1000 } } });
  } finally { bridge.stop(); }
});

test("permanent HTTP 400 on complete fails the command and unblocks the lane", async () => {
  const h = harness();
  await h.writer.refreshChats();
  h.ingest.outboxRows.push(row("bad-result", { kind: "identify" }), row("after", { kind: "clearSuggestionLearning" }));
  let badAttempts = 0;
  const origPost = h.ingest.post.bind(h.ingest);
  h.ingest.post = (async (kind: Parameters<typeof origPost>[0], body: Parameters<typeof origPost>[1]) => {
    if (kind === "complete" && (body as { clientKey: string; status: string }).clientKey === "bad-result" && (body as { status: string }).status === "sent") {
      badAttempts++;
      throw new Error("Comma ingest complete HTTP 400: ArgumentValidationError");
    }
    return origPost(kind, body);
  }) as typeof h.ingest.post;
  const bridge = h.start({
    handlers: {
      identify: { execute: async () => ({ kind: "identify", contact: { name: "Alex", confidence: "high", reasoning: "ok" } }) },
      clearSuggestionLearning: { execute: async () => ({ kind: "clearSuggestionLearning", ok: true }) },
    },
  });
  try {
    await bridge.flush();
    expect(badAttempts).toBe(1);
    expect(completions(h.ingest)).toEqual([
      expect.objectContaining({ clientKey: "bad-result", status: "unknown", error: expect.stringContaining("HTTP 400") }),
      expect.objectContaining({ clientKey: "after", status: "sent" }),
    ]);
  } finally { bridge.stop(); }
});

/** Convex refusing `complete` for one command, whenever `refuses` says so. */
function refuseCompletions(ingest: FakeIngest, clientKey: string, error: string, refuses: (body: { status: string; result?: unknown }) => boolean) {
  const post = ingest.post.bind(ingest);
  let refused = 0;
  ingest.post = (async (kind: Parameters<typeof post>[0], body: Parameters<typeof post>[1]) => {
    const receipt = body as { clientKey: string; status: string; result?: unknown };
    if (kind === "complete" && receipt.clientKey === clientKey && refuses(receipt)) {
      refused++;
      throw new Error(error);
    }
    return post(kind, body);
  }) as typeof ingest.post;
  return () => refused;
}

test("a completion Convex keeps answering with a 500 stops blocking the lane, and the text it was for stays sent", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  const h = harness();
  await h.writer.refreshChats();
  h.ingest.outboxRows.push(row("k1", { kind: "send", text: "first" }), row("k2", { kind: "send", text: "second" }));
  const refused = refuseCompletions(h.ingest, "k1", "Comma ingest complete HTTP 500", (body) => body.result !== undefined);
  const bridge = h.start();
  try {
    for (let pass = 0; pass < 4; pass++) await bridge.flush();
    expect(completions(h.ingest)).toEqual([]);
    await bridge.flush();
    // Five passes, then once more after Convex answered for the lease.
    expect(refused()).toBe(6);
    const [first, second] = completions(h.ingest);
    expect(first).toEqual({ clientKey: "k1", claimToken: "claim-k1", status: "sent", resultGuid: expect.any(String) });
    expect(second).toMatchObject({ clientKey: "k2", status: "sent", result: { kind: "send" } });
    expect(h.bb.sentTexts.map((text) => text.message)).toEqual(["first", "second"]);
  } finally { bridge.stop(); log.mockRestore(); }
});

test("a command whose result a client waits on ends unknown, not sent, when Convex keeps refusing its completion", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  const h = harness();
  await h.writer.refreshChats();
  h.ingest.outboxRows.push(row("link", { kind: "createFaceTimeLink" }));
  refuseCompletions(h.ingest, "link", "Comma ingest complete HTTP 500", (body) => body.status === "sent");
  const bridge = h.start();
  try {
    for (let pass = 0; pass < 5; pass++) await bridge.flush();
    expect(completions(h.ingest)).toEqual([expect.objectContaining({ clientKey: "link", status: "unknown", resultGuid: expect.any(String) })]);
    expect(h.bb.sentTexts).toHaveLength(1);
  } finally { bridge.stop(); log.mockRestore(); }
});

/** Convex answering a lane nothing but `error`, until `ends` says the outage is over. */
function outage(ingest: FakeIngest, error: string, ends: () => boolean) {
  const post = ingest.post.bind(ingest);
  let down = true;
  ingest.post = (async (kind: Parameters<typeof post>[0], body: Parameters<typeof post>[1]) => {
    if (kind === "complete" || kind === "renew") {
      down &&= !ends();
      if (down) throw new Error(error);
    }
    return post(kind, body);
  }) as typeof ingest.post;
}

test("an outage keeps the receipt however long it lasts, and the send is recorded in full when it ends", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  const h = harness();
  await h.writer.refreshChats();
  h.ingest.outboxRows.push(row("k1", { kind: "send", text: "once" }));
  let over = false;
  outage(h.ingest, "Comma ingest complete HTTP 503", () => over);
  const bridge = h.start();
  try {
    for (let pass = 0; pass < 12; pass++) await bridge.flush();
    expect(bridge.inFlight).toBe(1);
    over = true;
    await bridge.flush();
    expect(completions(h.ingest)).toEqual([expect.objectContaining({ clientKey: "k1", status: "sent", result: expect.anything() })]);
    expect(h.bb.sentTexts).toHaveLength(1);
  } finally { bridge.stop(); log.mockRestore(); }
});

test("an outage that ends between two receipts never leaves a text that went out as unknown, whichever call it ends at", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (let endsAt = 1; endsAt <= 24; endsAt++) {
      const h = harness();
      await h.writer.refreshChats();
      h.ingest.outboxRows.push(row("k1", { kind: "send", text: "once" }), row("file", { kind: "createFaceTimeLink" }));
      let calls = 0;
      outage(h.ingest, "Comma ingest HTTP 500", () => ++calls > endsAt);
      const bridge = h.start();
      try {
        for (let pass = 0; pass < 30; pass++) await bridge.flush();
        expect(completions(h.ingest).map((done) => [done.clientKey, done.status, "result" in done]), `ends at call ${endsAt}`).toEqual([["k1", "sent", true], ["file", "sent", true]]);
        expect(h.bb.sentTexts.filter((text) => text.message === "once")).toHaveLength(1);
      } finally { bridge.stop(); }
    }
  } finally { log.mockRestore(); }
});

test("why BlueBubbles refused a text is still recorded after an outage", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  const h = harness();
  await h.writer.refreshChats();
  h.ingest.outboxRows.push(row("k1", { kind: "send", text: "once" }));
  let over = false;
  outage(h.ingest, "Comma ingest complete HTTP 500", () => over);
  const bridge = h.start({ handlers: { send: { execute: async () => { throw new Error("Not a phone number"); } } } });
  try {
    for (let pass = 0; pass < 12; pass++) await bridge.flush();
    over = true;
    await bridge.flush();
    expect(completions(h.ingest)).toEqual([expect.objectContaining({ clientKey: "k1", status: "failed", error: "Not a phone number" })]);
  } finally { bridge.stop(); log.mockRestore(); }
});

test("a command whose every receipt Convex refuses does not hold up the texts behind it", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  const h = harness();
  await h.writer.refreshChats();
  h.ingest.outboxRows.push(row("k1", { kind: "send", text: "first" }), row("k2", { kind: "send", text: "second" }));
  refuseCompletions(h.ingest, "k1", "Comma ingest complete HTTP 500", () => true);
  const bridge = h.start();
  try {
    for (let pass = 0; pass < 6; pass++) await bridge.flush();
    expect(completions(h.ingest)).toEqual([expect.objectContaining({ clientKey: "k2", status: "sent" })]);
    expect(h.bb.sentTexts.map((text) => text.message)).toEqual(["first", "second"]);
  } finally { bridge.stop(); log.mockRestore(); }
});

test("a send completes while a slow AI command is still running on its own lane", async () => {
  const h = harness();
  await h.writer.refreshChats();
  let release: () => void = () => {};
  const slow = new Promise<void>((resolve) => { release = resolve; });
  h.ingest.outboxRows.push(row("ai", { kind: "suggestions", model: "opus", refresh: true }));
  h.ingest.outboxRows.push(row("send", { kind: "send", text: "hi there" }));
  const bridge = h.start({ handlers: { suggestions: { execute: async () => {
    await slow;
    return { kind: "suggestions", suggestions: { suggestions: [], event: null, recipeVersion: 3, selectedModel: "opus", servedModel: "opus",
      fallback: false, noReply: true, basedOnMessageGuid: null, stale: false, generatedAt: 1 } };
  } } } });
  try {
    for (let i = 0; i < 50 && !completions(h.ingest).length; i++) await Bun.sleep(5);
    expect(completions(h.ingest)).toEqual([expect.objectContaining({ clientKey: "send", status: "sent" })]);
    expect(h.bb.sentTexts).toEqual([{ chatGuid: CHAT, message: "hi there" }]);
    release();
    await bridge.flush();
    expect(completions(h.ingest).map((done) => done.clientKey)).toEqual(["send", "ai"]);
    const claims = h.ingest.calls.filter((call) => call.kind === "claim").map((call) => call.body.lane);
    expect(new Set(claims)).toEqual(new Set(["imessage", "ai"]));
    expect(h.lanes().sort()).toEqual(["ai", "imessage"]);
  } finally { bridge.stop(); }
});

/** Waits for the lane's background drain, up to a quarter of a second. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !done(); i++) await Bun.sleep(5);
}

test("typing doesn't wait for the chat directory, so a text behind it goes out while startup holds the writer", async () => {
  const h = harness();
  const startup = deferred();
  void h.writer.exclusive(() => startup.promise);
  h.ingest.outboxRows.push(row("dots", { kind: "typing", active: false, expiresAt: 0 }), row("text", { kind: "send", text: "on my way" }));
  const bridge = h.start();
  try {
    await until(() => completions(h.ingest).length === 2);
    expect(completions(h.ingest).map((done) => [done.clientKey, done.status])).toEqual([["dots", "sent"], ["text", "sent"]]);
  } finally { startup.resolve(); bridge.stop(); }
});

test("a read receipt waits for startup's chat directory, not for the rescan that follows it", async () => {
  const h = harness();
  const directory = deferred();
  const rescan = deferred();
  void h.writer.exclusive(async () => { await directory.promise; await h.writer.refreshChats(); await rescan.promise; });
  h.ingest.outboxRows.push(row("read", { kind: "markRead" }), row("text", { kind: "send", text: "on my way" }));
  const bridge = h.start();
  try {
    await Bun.sleep(20);
    expect(h.bb.markReadCalls).toEqual([]);
    directory.resolve();
    await until(() => completions(h.ingest).length === 2);
    expect(h.bb.markReadCalls).toEqual([CHAT]);
    expect(completions(h.ingest).map((done) => [done.clientKey, done.status])).toEqual([["read", "sent"], ["text", "sent"]]);
  } finally { directory.resolve(); rescan.resolve(); bridge.stop(); }
});
