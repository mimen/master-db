import { describe, expect, spyOn, test } from "bun:test";
import fc from "fast-check";
import type { ConvexClient } from "convex/browser";
import { FakeBlueBubbles } from "../bluebubbles-fake";
import { ChatCommands } from "../commands";
import { ContactBook } from "../contacts";
import { OverlayDb } from "../db";
import { imessageHandlers } from "./commands";
import { createAiHandlers } from "./commands/ai";
import type { LeaseTimers } from "./commands/lease";
import type { AiHandlers, HandlerMap, IMessageHandlers } from "./commands/types";
import { FakeIngest } from "./fake-ingest";
import { MessageWriter } from "./live";
import { aiLane, imessageLane, OutboxBridge, type OutboxRow } from "./outbox";

const CHAT = "iMessage;-;+15550001111";
const unavailable = { ok: false as const, error: "not implemented" };
const aiDefaults = createAiHandlers({
  ai: {
    replySuggestions: async () => unavailable,
    identify: async () => unavailable,
    recordSuggestionFeedback: () => unavailable,
    recordReactionFeedback: () => {},
    clearSuggestionLearning: () => { throw new Error("not implemented"); },
  },
});

function fakeClient() {
  const subscriptions = new Map<string, (rows: OutboxRow[]) => void>();
  let closed = 0;
  let subscribeCalls = 0;
  const client = {
    onUpdate: (_ref: unknown, args: { lane: string }, callback: (rows: OutboxRow[]) => void) => {
      subscribeCalls++;
      subscriptions.set(args.lane, callback);
      return () => { subscriptions.delete(args.lane); };
    },
    close: () => {
      closed++;
      return Promise.resolve();
    },
  } as unknown as ConvexClient;
  return {
    client,
    push: (lane: string, rows: OutboxRow[]) => subscriptions.get(lane)?.(rows),
    closed: () => closed,
    subscribeCalls: () => subscribeCalls,
    activeSubscriptions: () => subscriptions.size,
  };
}

function makeHarness(initialNow = 10_000) {
  let now = initialNow;
  const bb = new FakeBlueBubbles({
    chats: [{
      guid: CHAT,
      participants: [{ address: "+15550001111" }],
      messages: [{ guid: "m1", originalROWID: 1, text: "hello", dateCreated: 500 }],
    }],
  });
  const db = new OverlayDb(":memory:");
  const ingest = new FakeIngest();
  const contacts = new ContactBook(bb);
  const commands = new ChatCommands(bb, contacts);
  const writer = new MessageWriter({ bb, db, ingest });
  writer.conversationIds.set(CHAT, ingest.id);
  const clientRig = fakeClient();
  let intervalStarts = 0;
  let intervalClears = 0;
  const leaseTimers: LeaseTimers = {
    setInterval: (_cb, _ms) => {
      intervalStarts++;
      return { unref: () => {} } as ReturnType<typeof setInterval>;
    },
    clearInterval: () => { intervalClears++; },
  };
  const start = (opts: {
    handlers?: Partial<HandlerMap>;
    backgroundServices?: boolean;
    useLeaseTimers?: boolean;
  } = {}) => new OutboxBridge({
    config: { convexCloudUrl: "https://convex.test", commaBridgeSecret: "test" },
    ingest,
    client: clientRig.client,
    now: () => now,
    backgroundServices: opts.backgroundServices,
    leaseTimers: opts.useLeaseTimers === false ? undefined : leaseTimers,
    lanes: [
      imessageLane({ writer, commands, handlers: { ...imessageHandlers, ...opts.handlers } as IMessageHandlers }),
      aiLane({ ingest, handlers: { ...aiDefaults, ...opts.handlers } as AiHandlers }),
    ],
  });
  return {
    bb, db, ingest, writer, clientRig, start,
    setNow: (v: number) => { now = v; },
    intervalStarts: () => intervalStarts,
    intervalClears: () => intervalClears,
  };
}

function makeRow(clientKey: string, payload: OutboxRow["payload"], overrides: Partial<OutboxRow> = {}): OutboxRow {
  return {
    _id: `row-${clientKey}`,
    _creationTime: 10_000,
    clientKey,
    conversationId: "conversation-test",
    route: { platform: "imessage", chatGuid: CHAT },
    payload,
    claimToken: `claim-${clientKey}`,
    status: "claimed",
    attempts: 1,
    leaseUntil: 70_000,
    createdAt: 10_000,
    updatedAt: 10_000,
    ...overrides,
  } as OutboxRow;
}

const completions = (ingest: FakeIngest) =>
  ingest.calls.filter((call) => call.kind === "complete").map((call) => call.body);

describe("OutboxBridge property tests and bug history", () => {
  // Bug history: ed4e93f3 (Comma S1) — imessageLane must reject every non-iMessage platform route.
  test("[ed4e93f3] imessageLane rejects any non-imessage route platform without touching BlueBubbles", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 16 }).filter((p) => p !== "imessage"),
        fc.string({ minLength: 1, maxLength: 40 }).filter((s) => s.trim().length > 0),
        async (platform, text) => {
          const h = makeHarness();
          await h.writer.refreshChats();
          const row = makeRow("k-plat", { kind: "send", text }, {
            route: { platform, chatGuid: CHAT } as unknown as OutboxRow["route"],
          });
          h.ingest.outboxRows.push(row);
          const bridge = h.start();
          try {
            await bridge.flush();
            expect(h.bb.sentTexts).toEqual([]);
            const done = completions(h.ingest);
            expect(done).toHaveLength(1);
            expect(done[0]).toMatchObject({
              clientKey: "k-plat",
              status: "failed",
              error: `The iMessage lane can't run a ${platform} command`,
            });
          } finally {
            bridge.stop();
          }
        },
      ),
      { numRuns: 50 },
    );
  });

  test("conversationId, fencing token, and leaseUntil<=now boundaries hold for all commands", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<"send" | "markRead" | "rename" | "identify" | "suggestions">("send", "markRead", "rename", "identify", "suggestions"),
        fc.integer({ min: 0, max: 100_000 }),
        async (kind, now) => {
          // 1. Non-global commands without conversationId (even WITH a route) must fail before dispatch.
          const h1 = makeHarness(now);
          await h1.writer.refreshChats();
          let executed = 0;
          const payload = kind === "send"
            ? { kind: "send", text: "hi" }
            : kind === "markRead"
              ? { kind: "markRead" }
              : kind === "rename"
                ? { kind: "rename", name: "Group" }
                : kind === "identify"
                  ? { kind: "identify" }
                  : { kind: "suggestions", model: "opus", refresh: false };
          const noConv = makeRow("no-conv", payload as OutboxRow["payload"], {
            leaseUntil: now + 60_000,
          });
          delete noConv.conversationId;
          h1.ingest.outboxRows.push(noConv);
          const b1 = h1.start({
            handlers: {
              identify: { execute: async () => { executed++; return { kind: "identify", contact: { name: null, confidence: "low", reasoning: "" } }; } },
              suggestions: { execute: async () => { executed++; return { kind: "suggestions", suggestions: { suggestions: [], event: null, recipeVersion: 3, selectedModel: "opus", servedModel: "opus", fallback: false, noReply: true, basedOnMessageGuid: null, stale: false, generatedAt: 1 } }; } },
            },
          });
          try {
            await b1.flush();
            expect(executed).toBe(0);
            expect(h1.bb.sentTexts).toEqual([]);
            expect(completions(h1.ingest)[0]).toMatchObject({
              clientKey: "no-conv",
              status: "failed",
              error: "Command requires a conversation",
            });
          } finally {
            b1.stop();
          }

          // 2. Missing fencing token fails cleanly without running side effect.
          const h2 = makeHarness(now);
          await h2.writer.refreshChats();
          const noToken = makeRow("no-tok", { kind: "send", text: "blocked" }, {
            claimToken: "",
            leaseUntil: now + 60_000,
          });
          h2.ingest.outboxRows.push(noToken);
          const b2 = h2.start();
          try {
            await b2.flush();
            expect(h2.bb.sentTexts).toEqual([]);
            expect(completions(h2.ingest)[0]).toEqual({
              clientKey: "no-tok",
              claimToken: "",
              status: "failed",
              error: "Claim has no fencing token",
            });
          } finally {
            b2.stop();
          }

          // 3. Exact boundary leaseUntil === now is expired and skipped; a valid row behind it in the same claimed batch STILL executes.
          const h3 = makeHarness(now);
          await h3.writer.refreshChats();
          const expired = makeRow("exp", { kind: "send", text: "expired" }, { leaseUntil: now });
          const fresh = makeRow("ok", { kind: "send", text: "fresh" }, { leaseUntil: now + 1 });
          const origPost = h3.ingest.post.bind(h3.ingest);
          let claimedOnce = false;
          spyOn(h3.ingest, "post").mockImplementation((async (k: string, body: never) => {
            if (k === "claim" && (body as { lane: string }).lane === "imessage" && !claimedOnce) {
              claimedOnce = true;
              return [expired, fresh];
            }
            return origPost(k as never, body);
          }) as never);
          const b3 = h3.start();
          try {
            await b3.flush();
            expect(h3.bb.sentTexts).toEqual([{ chatGuid: CHAT, message: "fresh" }]);
            expect(completions(h3.ingest).map((c) => c.clientKey)).toEqual(["ok"]);
          } finally {
            b3.stop();
          }
        },
      ),
      { numRuns: 35 },
    );
  });

  test("send remembers clientKey for echo correlation while non-send commands do not, and non-longRunning commands never start lease timers", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z0-9]{4,12}$/),
        fc.stringMatching(/^[a-z0-9]{4,12}$/),
        fc.string({ minLength: 1, maxLength: 30 }).filter((s) => s.length > 0 && s.trim() === s),
        async (sendKey, otherKey, text) => {
          fc.pre(sendKey !== otherKey);
          const h = makeHarness();
          await h.writer.refreshChats();
          h.ingest.outboxRows.push(
            makeRow(sendKey, { kind: "send", text }),
            makeRow(otherKey, { kind: "markRead" }),
            makeRow("ai-short", { kind: "clearSuggestionLearning" }),
          );
          const bridge = h.start({
            handlers: {
              clearSuggestionLearning: { execute: async () => ({ kind: "clearSuggestionLearning", ok: true }) },
            },
          });
          try {
            await bridge.flush();
            expect(h.intervalStarts()).toBe(0);
            expect(completions(h.ingest).map((c) => c.status)).toEqual(["sent", "sent", "sent"]);
            const posted = await h.writer.postMessages([
              { guid: `echo-${sendKey}`, originalROWID: 100, text, dateCreated: 20_000, tempGuid: sendKey, chats: [{ guid: CHAT }] },
              { guid: `echo-${otherKey}`, originalROWID: 101, text: "x", dateCreated: 20_001, tempGuid: otherKey, chats: [{ guid: CHAT }] },
            ]);
            expect(posted.find((m) => m.guid === `echo-${sendKey}`)?.clientKey).toBe(sendKey);
            expect(posted.find((m) => m.guid === `echo-${otherKey}`)?.clientKey).toBeUndefined();

            // A long-running imessage command (e.g., createFaceTimeLink) MUST start the lease timer and stop it on completion.
            const longRow = makeRow("im-long", { kind: "createFaceTimeLink" });
            h.ingest.outboxRows.push(longRow);
            h.clientRig.push("imessage", [longRow]);
            await bridge.flush();
            expect(h.intervalStarts()).toBe(1);
            expect(h.intervalClears()).toBe(1);
          } finally {
            bridge.stop();
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  test("multi-row drain executes every row in FIFO order per lane, preserves non-Error failure text, and respects stop/pending/backgroundServices", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.string({ minLength: 1, maxLength: 12 }).filter((s) => s.length > 0 && s.trim() === s), { minLength: 2, maxLength: 5 }),
          fc.integer({ min: 100, max: 9999 }),
          async (texts, errCode) => {
            // 1. Sequential FIFO drain across multiple claim rounds.
            const h = makeHarness();
            await h.writer.refreshChats();
            texts.forEach((text, i) => {
              h.ingest.outboxRows.push(makeRow(`k-${i}`, { kind: "send", text }));
            });
            const clearIntervalSpy = spyOn(globalThis, "clearInterval");
            const bridge = h.start();
            try {
              await bridge.flush();
              expect(h.bb.sentTexts.map((s) => s.message)).toEqual(texts);
              expect(completions(h.ingest).map((c) => c.clientKey)).toEqual(texts.map((_, i) => `k-${i}`));
              expect(bridge.inFlight).toBe(0);
              expect(bridge.pending).toBe(0);

              // Empty subscription update must not trigger extra claim calls.
              const claimsBeforeEmpty = h.ingest.calls.filter((c) => c.kind === "claim").length;
              h.clientRig.push("imessage", []);
              await bridge.flush();
              expect(h.ingest.calls.filter((c) => c.kind === "claim").length).toBe(claimsBeforeEmpty);
            } finally {
              bridge.stop();
              expect(h.clientRig.closed()).toBe(1);
              expect(h.clientRig.activeSubscriptions()).toBe(0);
              expect(clearIntervalSpy).toHaveBeenCalled();
              clearIntervalSpy.mockRestore();
            }

            // 2. Non-Error rejection converts via String(error); failed complete receipt keeps pending === 2 (1 dirty + 1 inFlight).
            const h2 = makeHarness();
            h2.ingest.outboxRows.push(makeRow("non-err", { kind: "clearSuggestionLearning" }));
            h2.ingest.fail = "complete";
            const b2 = h2.start({
              handlers: {
                clearSuggestionLearning: { execute: async () => { throw errCode; } },
              },
            });
            try {
              await b2.flush();
              expect(b2.inFlight).toBe(1);
              expect(b2.pending).toBe(2);
              h2.ingest.fail = null;
              await b2.flush();
              expect(completions(h2.ingest).at(-1)).toMatchObject({
                clientKey: "non-err",
                status: "failed",
                error: String(errCode),
              });
              expect(b2.pending).toBe(0);
            } finally {
              b2.stop();
            }

            // 3. stop() during execution aborts draining the remaining rows in a batch and does not re-request.
            const h3 = makeHarness();
            await h3.writer.refreshChats();
            let release!: () => void;
            let entered!: () => void;
            const started = new Promise<void>((r) => { entered = r; });
            const gate = new Promise<void>((r) => { release = r; });
            const row1 = makeRow("s1", { kind: "send", text: "first" });
            const row2 = makeRow("s2", { kind: "send", text: "second" });
            const origPost = h3.ingest.post.bind(h3.ingest);
            let claimCount = 0;
            spyOn(h3.ingest, "post").mockImplementation((async (k: string, body: never) => {
              if (k === "claim" && (body as { lane: string }).lane === "imessage") {
                claimCount++;
                return claimCount === 1 ? [row1, row2] : [];
              }
              return origPost(k as never, body);
            }) as never);
            let sentCount = 0;
            const b3 = h3.start({
              handlers: {
                send: {
                  execute: async () => {
                    sentCount++;
                    entered();
                    await gate;
                    return { kind: "send", message: { guid: "g1", chatGuid: CHAT, text: "first", dateCreated: 1, isFromMe: true, attachments: [], reactions: [], mentions: [] } as never };
                  },
                },
              },
            });
            const flushing = b3.flush();
            await started;
            b3.stop();
            release();
            await flushing;
            expect(sentCount).toBe(1);
            expect(claimCount).toBe(1);

            // 4. backgroundServices: false subscribes to nothing and claims nothing even with valid config.
            const h4 = makeHarness();
            h4.ingest.outboxRows.push(makeRow("bg-off", { kind: "send", text: "ignored" }));
            const b4 = h4.start({ backgroundServices: false });
            try {
              await b4.flush();
              expect(h4.clientRig.subscribeCalls()).toBe(0);
              expect(h4.ingest.calls).toEqual([]);
            } finally {
              b4.stop();
            }
          },
        ),
        { numRuns: 20 },
      );
    } finally {
      log.mockRestore();
    }
  });
});
