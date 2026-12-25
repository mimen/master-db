import { convexTest, type TestConvex } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";

import { resultFromReceipt } from "../../apps/imsg/client/src/lib/command-results";
import { NOT_SENT_AFTER_MS, NOT_SENT_ERROR } from "../../apps/imsg/shared/pending-send";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ALLOWED_EMAIL } from "../_lib/authed";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);
type T = TestConvex<typeof schema>;

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

async function setup(primaryChatGuid = "iMessage;-;+15550001111") {
  const t = convexTest(schema, modules);
  const userId = await t.run((ctx) => ctx.db.insert("users", { email: ALLOWED_EMAIL }));
  const c = await t.run((ctx) => ctx.db.insert("comma_conversations", {
    conversationKey: "dm:+15550001111", primaryChatGuid, chatGuids: [primaryChatGuid], displayName: "Alex", isGroup: false,
    participants: [], lastMessageAt: 1, isSpam: false, hasGroupPhoto: false, updatedAt: 1,
    lastMessage: { guid: "earlier", text: "earlier", dateCreated: 1, isFromMe: false, senderName: null, hasAttachments: false },
  }));
  await t.run((ctx) => ctx.db.insert("comma_messages", {
    guid: "earlier", conversationId: c, chatGuid: primaryChatGuid, dateCreated: 1, isFromMe: false, text: "earlier", service: "iMessage",
    error: 0, edited: false, retracted: false, isTapback: false, reactions: [], isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 1,
  }));
  return { t, as: t.withIdentity({ subject: `${userId}|session` }), c };
}

const send = (as: ReturnType<T["withIdentity"]>, c: Id<"comma_conversations">, reply = true) =>
  as.mutation(api.comma.outbox.enqueue, { clientKey: "k", conversationId: c, payload: { kind: "send", text: "hello", ...(reply ? { replyToGuid: "earlier" } : {}) } });

const state = (t: T) => t.run(async (ctx) => ({
  bubbles: (await ctx.db.query("comma_messages").collect()).filter((m) => m.isFromMe).map((m) => [m.guid, m.sendState ?? null]),
  outbox: (await ctx.db.query("comma_outbox").collect()).map((r) => [r.clientKey, r.status]),
  last: (await ctx.db.query("comma_conversations").first())?.lastMessage?.guid,
}));

describe("a pending send", () => {
  test("shows queued, then sending once the bridge claims it", async () => {
    const { t, as, c } = await setup();
    await send(as, c);
    expect(await state(t)).toEqual({ bubbles: [["temp-k", "queued"]], outbox: [["k", "pending"]], last: "temp-k" });
    await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 10, lane: "imessage" });
    expect((await state(t)).bubbles).toEqual([["temp-k", "sending"]]);
  });

  test.each([
    ["iMessage;-;+15550001111", "iMessage"],
    ["SMS;-;+15550001111", "SMS"],
    ["RCS;-;+15550001111", "SMS"],
  ])("routed through %s shows as %s", async (chatGuid, service) => {
    const { t, as, c } = await setup(chatGuid);
    await send(as, c, false);
    const bubble = await t.run((ctx) => ctx.db.query("comma_messages").withIndex("by_guid", (q) => q.eq("guid", "temp-k")).unique());
    expect(bubble).toMatchObject({ imessage: { chatGuid, service } });
  });

  test("a failed or unknown outcome strands it as failed", async () => {
    const { t, as, c } = await setup();
    await send(as, c);
    const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 10, lane: "imessage" });
    await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "k", claimToken: claim!.claimToken!, status: "unknown" });
    const [bubble] = await t.run((ctx) => ctx.db.query("comma_messages").withIndex("by_guid", (q) => q.eq("guid", "temp-k")).collect());
    expect(bubble).toMatchObject({ sendState: "failed", imessage: { error: 1 } });
  });
});

describe("a send whose answer was lost", () => {
  const CHAT = "iMessage;-;+15550001111";
  /** What the Mac reports when it reads a message it didn't hear arrive: no key. */
  const copy = (c: Id<"comma_conversations">, guid: string, text = "hello", isFromMe = true) => ({
    guid, conversationId: c, chatGuid: CHAT, dateCreated: Date.now(), isFromMe, text, service: "iMessage" as const,
    error: 0, edited: false, retracted: false, isTapback: false, reactions: [], isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 1000,
  });
  const reads = (t: T, ...messages: (ReturnType<typeof copy> & { clientKey?: string })[]) => t.mutation(internal.comma.internal.upsertMessages, { messages });
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
  /** The Mini takes the send, then stops before its receipt. */
  const claim = async (t: T, as: ReturnType<T["withIdentity"]>, c: Id<"comma_conversations">) => {
    await send(as, c, false);
    await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 1, lane: "imessage" });
  };
  const expireLease = async (t: T) => {
    later(2_000);
    await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 0, lane: "imessage" });
  };
  const landed = { bubbles: [["real-k", null]], outbox: [["k", "sent"]], last: "real-k" };

  test("lands on the Mac's copy whenever that is read, and the copy takes its key so the app drops its failed bubble", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, as, c } = await setup();
    await claim(t, as, c);
    const real = copy(c, "real-k");
    await expireLease(t);
    expect(await state(t)).toMatchObject({ bubbles: [["temp-k", "failed"]], outbox: [["k", "unknown"]] });
    await expect(as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k", retryKey: "k2" })).rejects.toThrow("Still checking");
    later(10 * 60_000);
    await reads(t, real);
    expect(await state(t)).toEqual(landed);
    expect((await t.run((ctx) => ctx.db.query("comma_messages").withIndex("by_clientKey", (q) => q.eq("clientKey", "k")).unique()))?.guid).toBe("real-k");
  });

  test("lands on a copy that was read before its lease ran out", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, as, c } = await setup();
    await claim(t, as, c);
    await reads(t, copy(c, "real-k"));
    await expireLease(t);
    expect(await state(t)).toEqual(landed);
    // The app is still waiting on the command, and a receipt without its message would read as "Couldn't send".
    const commandId = (await t.run((ctx) => ctx.db.query("comma_outbox").first()))!._id;
    const receipt = await as.query(api.comma.outbox.getCommand, { commandId });
    expect(receipt).toMatchObject({ status: "sent", result: { kind: "send", message: { guid: "real-k", text: "hello", clientKey: "k", error: 0 } } });
    expect(resultFromReceipt(receipt!, "send")).toBeDefined();
  });

  test("a copy Messages marked as failed keeps that error in the receipt", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, as, c } = await setup();
    await claim(t, as, c);
    await reads(t, { ...copy(c, "real-k"), clientKey: "k", error: 22 });
    await expireLease(t);
    const row = await t.run((ctx) => ctx.db.query("comma_outbox").first());
    expect(row).toMatchObject({ status: "sent", result: { message: { guid: "real-k", error: 22 } } });
  });

  test("stays Not delivered when the Mac reports nothing like it, and can then be retried", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, as, c } = await setup();
    await claim(t, as, c);
    await expireLease(t);
    await reads(t, copy(c, "theirs", "hello", false), copy(c, "other", "hello?"));
    later(4 * 60_000);
    // The same words minutes later are another message.
    await reads(t, copy(c, "again"));
    expect((await state(t)).outbox).toEqual([["k", "unknown"]]);
    await as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k", retryKey: "k2" });
    expect((await state(t)).outbox).toContainEqual(["k2", "pending"]);
  });

  test("a send lost in a long outage neither takes the same words from later nor reads the whole outage to find out", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, as, c } = await setup();
    await claim(t, as, c);
    later(2 * 60 * 60_000);
    const typedOnThePhone = copy(c, "phone");
    later(60 * 60_000);
    await expireLease(t);
    await reads(t, typedOnThePhone);
    expect((await state(t)).outbox).toEqual([["k", "unknown"]]);
  });

  test("never takes a copy another send owns, or one from before it was written", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, as, c } = await setup();
    await reads(t, copy(c, "before"));
    later(60_000);
    await t.run((ctx) => ctx.db.insert("comma_outbox", { clientKey: "first", lane: "imessage", status: "sent", attempts: 1, conversationId: c,
      payload: { kind: "send", text: "hello" }, resultGuid: "owned", createdAt: Date.now(), updatedAt: Date.now() }));
    await reads(t, copy(c, "owned"));
    await claim(t, as, c);
    await expireLease(t);
    expect((await state(t)).outbox).toEqual([["first", "sent"], ["k", "unknown"]]);
  });
});

describe("Not sent", () => {
  test("a send nothing took in time fails as Not sent and the bridge never claims it", async () => {
    vi.useFakeTimers();
    const { t, as, c } = await setup();
    await send(as, c);
    vi.advanceTimersByTime(NOT_SENT_AFTER_MS);
    await t.finishInProgressScheduledFunctions();
    expect(await state(t)).toEqual({ bubbles: [["temp-k", "notSent"]], outbox: [["k", "failed"]], last: "temp-k" });
    expect(await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 10, lane: "imessage" })).toEqual([]);
    const row = await t.run((ctx) => ctx.db.query("comma_outbox").first());
    expect(row?.error).toBe(NOT_SENT_ERROR);
  });

  test("a claim after the window expires the send instead of sending it, even before the scheduled expiry runs", async () => {
    const { t, as, c } = await setup();
    await send(as, c);
    const claimed = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now() + NOT_SENT_AFTER_MS, leaseMs: 1000, limit: 10, lane: "imessage" });
    expect(claimed).toEqual([]);
    expect((await state(t)).bubbles).toEqual([["temp-k", "notSent"]]);
  });

  test("a send the bridge took in time is left alone by the expiry", async () => {
    vi.useFakeTimers();
    const { t, as, c } = await setup();
    await send(as, c);
    await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: NOT_SENT_AFTER_MS * 2, limit: 10, lane: "imessage" });
    vi.advanceTimersByTime(NOT_SENT_AFTER_MS);
    await t.finishInProgressScheduledFunctions();
    expect(await state(t)).toEqual({ bubbles: [["temp-k", "sending"]], outbox: [["k", "claimed"]], last: "temp-k" });
  });
});

describe("Not sent, for the sends that draw no pending row", () => {
  const attachment = (t: T) => t.run((ctx) => ctx.storage.store(new Blob(["photo"], { type: "image/jpeg" })));

  test("an attachment nothing took in time fails as Not sent instead of going out when the Mini comes back", async () => {
    vi.useFakeTimers();
    const { t, as, c } = await setup();
    const storageId = await attachment(t);
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "a", conversationId: c, payload: { kind: "sendAttachment", storageId, filename: "photo.jpg", mimeType: "image/jpeg", isAudioMessage: false } });
    vi.advanceTimersByTime(NOT_SENT_AFTER_MS);
    await t.finishInProgressScheduledFunctions();
    expect((await state(t)).outbox).toEqual([["a", "failed"]]);
    expect(await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 10, lane: "imessage" })).toEqual([]);
  });

  test("a new chat claimed after the window is expired, not created", async () => {
    const { t, as } = await setup();
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "n", payload: { kind: "createChat", addresses: ["+15550002222"], text: "hi" } });
    expect(await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now() + NOT_SENT_AFTER_MS, leaseMs: 1000, limit: 10, lane: "imessage" })).toEqual([]);
    const row = await t.run((ctx) => ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", "n")).unique());
    expect(row).toMatchObject({ status: "failed", error: NOT_SENT_ERROR });
  });
});

describe("cancelSend", () => {
  test("removes a queued send's bubble and outbox row and gives the preview back", async () => {
    const { t, as, c } = await setup();
    await send(as, c);
    expect(await as.mutation(api.comma.pendingSends.cancelSend, { clientKey: "k" })).toBe(true);
    expect(await state(t)).toEqual({ bubbles: [], outbox: [], last: "earlier" });
    expect(await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 10, lane: "imessage" })).toEqual([]);
  });

  test("refuses once the bridge has the send", async () => {
    const { t, as, c } = await setup();
    await send(as, c);
    await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 10, lane: "imessage" });
    expect(await as.mutation(api.comma.pendingSends.cancelSend, { clientKey: "k" })).toBe(false);
    expect((await state(t)).outbox).toEqual([["k", "claimed"]]);
  });

  test("discards a send that did not go out: its bubble goes and the preview comes back", async () => {
    const { t, as, c } = await setup();
    await send(as, c);
    const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 10, lane: "imessage" });
    await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "k", claimToken: claim!.claimToken!, status: "failed", error: "offline" });
    expect(await as.mutation(api.comma.pendingSends.cancelSend, { clientKey: "k" })).toBe(true);
    expect(await state(t)).toEqual({ bubbles: [], outbox: [], last: "earlier" });
  });

  test("a send that never reached Convex has nothing to cancel", async () => {
    const { as } = await setup();
    expect(await as.mutation(api.comma.pendingSends.cancelSend, { clientKey: "never" })).toBe(true);
  });

  test("requires Convex Auth", async () => {
    const { t } = await setup();
    await expect(t.mutation(api.comma.pendingSends.cancelSend, { clientKey: "k" })).rejects.toThrow();
  });
});

describe("retrySend", () => {
  test("replaces a Not sent bubble with a new queued send of the same message", async () => {
    const { t, as, c } = await setup();
    await send(as, c);
    await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now() + NOT_SENT_AFTER_MS, leaseMs: 1000, limit: 10, lane: "imessage" });
    const first = await as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k", retryKey: "k2" });
    const again = await as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k", retryKey: "k2" });
    expect(again).toBe(first);
    expect(await state(t)).toEqual({ bubbles: [["temp-k2", "queued"]], outbox: [["k", "failed"], ["k2", "pending"]], last: "temp-k2" });
    const retried = await t.run((ctx) => ctx.db.get(first));
    expect(retried?.payload).toEqual({ kind: "send", text: "hello", replyToGuid: "earlier" });
  });

  test("never resends a send that is still queued, on its way, or sent", async () => {
    const { t, as, c } = await setup();
    await send(as, c);
    await expect(as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k", retryKey: "k2" })).rejects.toThrow("can be retried");
    const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 10, lane: "imessage" });
    await expect(as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k", retryKey: "k2" })).rejects.toThrow("can be retried");
    await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "k", claimToken: claim!.claimToken!, status: "sent" });
    await expect(as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k", retryKey: "k2" })).rejects.toThrow("can be retried");
    expect((await state(t)).outbox).toEqual([["k", "sent"]]);
  });
});

describe("settle anchoring", () => {
  test("a settle taken on a queued send holds once that send lands under its real guid", async () => {
    const { t, as, c } = await setup();
    await send(as, c);
    const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 10, lane: "imessage" });
    await as.mutation(api.comma.triage.settle, { conversationId: c, anchor: "temp-k" });
    await t.mutation(internal.comma.internal.upsertMessages, { messages: [{
      guid: "REAL", conversationId: c, chatGuid: "iMessage;-;+15550001111", dateCreated: Date.now(), isFromMe: true, text: "hello",
      service: "iMessage", error: 0, edited: false, retracted: false, isTapback: false, reactions: [], isGroupEvent: false,
      mentions: [], attachmentGuids: [], sourceVersion: 1000,
    }] });
    await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "k", claimToken: claim!.claimToken!, status: "sent", resultGuid: "REAL" });
    const triage = await t.run((ctx) => ctx.db.query("comma_conversation_state").first());
    expect(triage?.dismissedWaitingGuid).toBe("REAL");
    expect((await state(t)).bubbles).toEqual([["REAL", null]]);
  });
});

describe("outbox and send integrity regressions", () => {
  test("a markRead for a deleted conversation never stalls claimOutbox or blocks sends behind it", async () => {
    const { t, as, c } = await setup();
    const c2 = await t.run((ctx) => ctx.db.insert("comma_conversations", {
      conversationKey: "dm:+15550002222", primaryChatGuid: "iMessage;-;+15550002222", chatGuids: ["iMessage;-;+15550002222"],
      displayName: "Bob", isGroup: false, participants: [], lastMessageAt: 1, isSpam: false, hasGroupPhoto: false, updatedAt: 1,
    }));
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "mr-1", conversationId: c, payload: { kind: "markRead" } });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "send-2", conversationId: c2, payload: { kind: "send", text: "still goes" } });
    await t.run((ctx) => ctx.db.delete(c));
    const first = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 1, lane: "imessage" });
    expect(first.map((row) => row.clientKey)).toEqual(["mr-1"]);
    const second = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 1, lane: "imessage" });
    expect(second.map((row) => row.clientKey)).toEqual(["send-2"]);
  });

  test("cancelSend removes the pending bubble on Slack as well as iMessage", async () => {
    vi.useFakeTimers();
    const { t, as } = await setup();
    const accountId = await t.run((ctx) => ctx.db.insert("comma_accounts", {
      platform: "slack", externalId: "T1:U1", label: "Work", selfHandles: ["slack:U1"], health: "ok", createdAt: 1,
    }));
    const sc = await t.run((ctx) => ctx.db.insert("comma_conversations", {
      platform: "slack", accountId, conversationKey: "dm:D1", kind: "dm", slack: { channel: "D1" },
      displayName: "Sam", isGroup: false, participants: [{ address: "slack:U2", name: "Sam" }], lastMessageAt: 1, isSpam: false, updatedAt: 1,
      lastMessage: { guid: "slack-earlier", text: "hey", dateCreated: 1, isFromMe: false, senderName: "Sam", hasAttachments: false },
    }));
    await t.run((ctx) => ctx.db.insert("comma_messages", {
      platform: "slack", accountId, guid: "slack-earlier", conversationId: sc, dateCreated: 1, isFromMe: false, text: "hey",
      edited: false, retracted: false, isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 1,
    }));
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "sk-1", conversationId: sc, payload: { kind: "send", text: "reply" } });
    const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 1, lane: "slack" });
    await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "sk-1", claimToken: claim!.claimToken!, status: "failed", error: "nope" });
    expect(await as.mutation(api.comma.pendingSends.cancelSend, { clientKey: "sk-1" })).toBe(true);
    const bubbles = await t.run((ctx) => ctx.db.query("comma_messages").withIndex("by_conversation_date", (q) => q.eq("conversationId", sc)).collect());
    expect(bubbles.map((m) => m.guid)).toEqual(["slack-earlier"]);
    expect((await t.run((ctx) => ctx.db.get(sc)))?.lastMessage?.guid).toBe("slack-earlier");
  });

  test("retrySend refuses a second retry from another device while the first retry is active or sent, but allows retrying after a failed retry", async () => {
    const { t, as, c } = await setup();
    await send(as, c);
    await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now() + NOT_SENT_AFTER_MS, leaseMs: 1000, limit: 10, lane: "imessage" });
    const r1 = await as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k", retryKey: "k2" });
    const dup = await as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k", retryKey: "k3" });
    expect(dup).toBe(r1);
    expect((await state(t)).outbox).toEqual([["k", "failed"], ["k2", "pending"]]);

    // If k2 also fails, a later retry is allowed and replaces it.
    const [claim2] = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 10, lane: "imessage" });
    await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "k2", claimToken: claim2!.claimToken!, status: "failed", error: "again" });
    const r3 = await as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k", retryKey: "k4" });
    expect(r3).not.toBe(r1);
    expect((await state(t)).outbox.map(([key]) => key)).toEqual(["k", "k2", "k4"]);

    // A device that still shows k as failed asks about k4, the last try, not about k2, which failed.
    expect(await as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k", retryKey: "k5" })).toBe(r3);
    expect(await as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k2", retryKey: "k6" })).toBe(r3);
    expect((await state(t)).outbox.map(([key]) => key)).toEqual(["k", "k2", "k4"]);
  });

  test("a retry tapped on a dead connection is refused when it arrives after the deadline, and the bubble stays", async () => {
    const { t, as, c } = await setup();
    await send(as, c);
    await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now() + NOT_SENT_AFTER_MS, leaseMs: 1000, limit: 10, lane: "imessage" });
    const before = await state(t);
    await expect(as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k", retryKey: "k2", clientSentAt: Date.now() - NOT_SENT_AFTER_MS })).rejects.toThrow(NOT_SENT_ERROR);
    expect(await state(t)).toEqual(before);
    await as.mutation(api.comma.pendingSends.retrySend, { clientKey: "k", retryKey: "k2", clientSentAt: Date.now() });
    expect((await state(t)).outbox).toEqual([["k", "failed"], ["k2", "pending"]]);
  });

  test("a failed or expired send stamps sendState onto conversation.lastMessage so it stops looking like Waiting", async () => {
    const { t, as, c } = await setup();
    await send(as, c);
    expect((await t.run((ctx) => ctx.db.get(c)))?.lastMessage?.sendState).toBe("queued");
    await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now() + NOT_SENT_AFTER_MS, leaseMs: 1000, limit: 10, lane: "imessage" });
    expect((await t.run((ctx) => ctx.db.get(c)))?.lastMessage?.sendState).toBe("notSent");
  });

  test("a send replayed after a dropped connection past the deadline is refused, while an already-queued key stays idempotent", async () => {
    const { as, c } = await setup();
    await expect(as.mutation(api.comma.outbox.enqueue, {
      clientKey: "stale-1", conversationId: c, clientSentAt: Date.now() - NOT_SENT_AFTER_MS - 1_000,
      payload: { kind: "send", text: "hours later" },
    })).rejects.toThrow(NOT_SENT_ERROR);

    const id = await as.mutation(api.comma.outbox.enqueue, {
      clientKey: "fresh-1", conversationId: c, clientSentAt: Date.now(),
      payload: { kind: "send", text: "on time" },
    });
    expect(await as.mutation(api.comma.outbox.enqueue, {
      clientKey: "fresh-1", conversationId: c, clientSentAt: Date.now() - NOT_SENT_AFTER_MS - 1_000,
      payload: { kind: "send", text: "on time" },
    })).toBe(id);
  });

  test("editing an agent email draft before sending still clears the draft and settles its agent chat", async () => {
    vi.useFakeTimers();
    const { t, as } = await setup();
    const accountId = await t.run((ctx) => ctx.db.insert("comma_accounts", {
      platform: "gmail", externalId: "m@auf.test", label: "m@auf.test", selfHandles: ["m@auf.test"], health: "ok", createdAt: 1,
    }));
    const ec = await t.run((ctx) => ctx.db.insert("comma_conversations", {
      platform: "gmail", accountId, conversationKey: "gmail:t1", kind: "emailThread", isGroup: true, unlisted: true,
      gmail: { threadId: "t1", subject: "Doors", inInbox: true, bulk: false },
      displayName: "Doors", participants: [{ address: "sam@x.co", name: "Sam" }], lastMessageAt: 1, isSpam: false, updatedAt: 1,
    }));
    const chatId = await t.run((ctx) => ctx.db.insert("comma_agent_chats", {
      conversationId: ec, title: "Draft reply", state: "idle", model: "claude-opus-5-6", effort: "medium", awaitingApproval: false,
      createdAt: 1, updatedAt: 1,
    }));
    await t.run((ctx) => ctx.db.insert("comma_drafts", {
      conversationId: ec, text: "Original agent reply", source: "agent", agentChatId: chatId, updatedAt: 1,
    }));
    await as.mutation(api.comma.outbox.enqueue, {
      clientKey: "em-1", conversationId: ec,
      payload: { kind: "send", text: "Edited by Milad", replyToGuid: "m1", email: { to: ["sam@x.co"], cc: [], subject: "Re: Doors" } },
    });
    const remaining = await t.run((ctx) => ctx.db.query("comma_drafts").withIndex("by_conversationId", (q) => q.eq("conversationId", ec)).unique());
    expect(remaining).toBeNull();
    expect((await t.run((ctx) => ctx.db.get(chatId)))?.settledAt).toBeDefined();
  });

  test("readConversation caps readAt at lastMessageAt so a late message dated before the tap still counts as unread", async () => {
    const { t, as, c } = await setup();
    await as.mutation(api.comma.triage.markRead, { conversationId: c, at: Date.now() });
    const row = await t.run((ctx) => ctx.db.query("comma_conversation_state").withIndex("by_conversationId", (q) => q.eq("conversationId", c)).unique());
    expect(row?.readAt).toBe(1);
  });

  test("a refused upload can be linked to a retry command, and repeated recordUpload stays idempotent", async () => {
    vi.useFakeTimers();
    const { t, as, c } = await setup();
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["img"], { type: "image/jpeg" })));
    await t.mutation(internal.comma.drafts.recordUpload, { storageId, filename: "a.jpg", mimeType: "image/jpeg" });
    await t.mutation(internal.comma.drafts.recordUpload, { storageId, filename: "a.jpg", mimeType: "image/jpeg" });
    const uploads = await t.run((ctx) => ctx.db.query("comma_uploads").withIndex("by_storageId", (q) => q.eq("storageId", storageId)).collect());
    expect(uploads).toHaveLength(1);

    const cmd1 = await as.mutation(api.comma.outbox.enqueue, {
      clientKey: "att-1", conversationId: c,
      payload: { kind: "sendAttachment", storageId, filename: "a.jpg", mimeType: "image/jpeg", isAudioMessage: false },
    });
    const [claim1] = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 1, lane: "imessage" });
    await t.mutation(internal.comma.media.bridgeMedia, { request: { kind: "upload", commandId: cmd1, storageId } });
    await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "att-1", claimToken: claim1!.claimToken!, status: "failed", error: "bb refused" });

    const cmd2 = await as.mutation(api.comma.outbox.enqueue, {
      clientKey: "att-2", conversationId: c,
      payload: { kind: "sendAttachment", storageId, filename: "a.jpg", mimeType: "image/jpeg", isAudioMessage: false },
    });
    const url = await t.mutation(internal.comma.media.bridgeMedia, { request: { kind: "upload", commandId: cmd2, storageId } });
    expect(typeof url).toBe("string");
  });

  test("retrySend refuses an unknown Slack send while its verification window is active, and allows it afterwards", async () => {
    vi.useFakeTimers();
    const { t, as } = await setup();
    const accountId = await t.run((ctx) => ctx.db.insert("comma_accounts", {
      platform: "slack", externalId: "T1", label: "AUF", selfHandles: ["slack:U1"], health: "ok", createdAt: 1,
    }));
    const sc = await t.run((ctx) => ctx.db.insert("comma_conversations", {
      platform: "slack", accountId, conversationKey: "dm:D1", kind: "dm", slack: { channel: "D1" },
      displayName: "Sam", isGroup: false, participants: [{ address: "slack:U2", name: "Sam" }], lastMessageAt: 1, isSpam: false, updatedAt: 1,
    }));
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "sk-unk", conversationId: sc, payload: { kind: "send", text: "checking" } });
    const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 1000, limit: 1, lane: "slack" });
    await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "sk-unk", claimToken: claim!.claimToken!, status: "unknown", error: "timeout" });

    await expect(as.mutation(api.comma.pendingSends.retrySend, { clientKey: "sk-unk", retryKey: "sk-retry" }))
      .rejects.toThrow("Still checking whether this send went through");

    // The last check can start at two minutes and wait half a minute on each request it makes.
    vi.setSystemTime(Date.now() + 2 * 60_000 + 40_000);
    await expect(as.mutation(api.comma.pendingSends.retrySend, { clientKey: "sk-unk", retryKey: "sk-retry" })).rejects.toThrow("Still checking");
    vi.setSystemTime(Date.now() + 60_000);
    const id = await as.mutation(api.comma.pendingSends.retrySend, { clientKey: "sk-unk", retryKey: "sk-retry" });
    expect(id).toBeDefined();
  });

  test("cancelling the only pending send clears the conversation preview while un-backfilled snapshots stay intact", async () => {
    const { t, as } = await setup();
    const emptyConv = await t.run((ctx) => ctx.db.insert("comma_conversations", {
      conversationKey: "dm:+15550002222", primaryChatGuid: "iMessage;-;+15550002222", chatGuids: ["iMessage;-;+15550002222"],
      displayName: "Empty", isGroup: false, participants: [], lastMessageAt: 0, isSpam: false, hasGroupPhoto: false, updatedAt: 1,
    }));
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "only-pending", conversationId: emptyConv, payload: { kind: "send", text: "draft send" } });
    expect((await t.run((ctx) => ctx.db.get(emptyConv)))?.lastMessage?.guid).toBe("temp-only-pending");
    expect(await as.mutation(api.comma.pendingSends.cancelSend, { clientKey: "only-pending" })).toBe(true);
    expect((await t.run((ctx) => ctx.db.get(emptyConv)))?.lastMessage).toBeUndefined();

    const snapConv = await t.run((ctx) => ctx.db.insert("comma_conversations", {
      conversationKey: "dm:+15550003333", primaryChatGuid: "iMessage;-;+15550003333", chatGuids: ["iMessage;-;+15550003333"],
      displayName: "Snap", isGroup: false, participants: [], lastMessageAt: 500, isSpam: false, hasGroupPhoto: false, updatedAt: 1,
      lastMessage: { guid: "unbackfilled-real", text: "old preview", dateCreated: 500, isFromMe: false, senderName: null, hasAttachments: false },
    }));
    await t.run(async (ctx) => {
      const { refreshLastMessage } = await import("./pendingSends");
      await refreshLastMessage(ctx, snapConv);
    });
    expect((await t.run((ctx) => ctx.db.get(snapConv)))?.lastMessage?.guid).toBe("unbackfilled-real");
  });

  test("a cross-conversation echo retires the old conversation's pending bubble and refreshes its preview", async () => {
    const { t, as, c } = await setup();
    const other = await t.run((ctx) => ctx.db.insert("comma_conversations", {
      conversationKey: "dm:+15550004444", primaryChatGuid: "iMessage;-;+15550004444", chatGuids: ["iMessage;-;+15550004444"],
      displayName: "Other", isGroup: false, participants: [], lastMessageAt: 1, isSpam: false, hasGroupPhoto: false, updatedAt: 1,
    }));
    await send(as, c, false);
    await t.mutation(internal.comma.internal.upsertMessages, {
      messages: [{
        guid: "real-elsewhere", conversationId: other, chatGuid: "iMessage;-;+15550004444", dateCreated: 5000,
        isFromMe: true, text: "hello", service: "iMessage", error: 0, edited: false, retracted: false,
        isTapback: false, reactions: [], isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 1,
        clientKey: "k",
      }],
    });
    expect((await t.run((ctx) => ctx.db.get(c)))?.lastMessage?.guid).toBe("earlier");
    const leftover = await t.run((ctx) => ctx.db.query("comma_messages").withIndex("by_guid", (q) => q.eq("guid", "temp-k")).unique());
    expect(leftover).toBeNull();
  });
});
