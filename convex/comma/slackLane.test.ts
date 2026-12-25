import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { pendingGuid } from "../../apps/imsg/shared/pending-send";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ALLOWED_EMAIL } from "../_lib/authed";
import schema from "../schema";
import type { CommaOutboxPayload } from "../schema/comma/validators";
import { normalizeModules } from "../test-utils.vitest";

import { sealCredentials } from "./credentials";
import { eventCallback, FakeSlack, MILAD, signedEvent, stubSlackEnv, TEAM, TOKEN } from "./fakeSlack.vitest";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);
const SAM = "U0SAM";
const SAM_TS = "1700000000.000100";

let slack: FakeSlack;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: Date.now() });
  stubSlackEnv();
  slack = new FakeSlack().install();
  slack.users.set(SAM, { id: SAM, name: "Sam Lee" });
  slack.channel({ id: "D1", type: "im", user: SAM, messages: [{ ts: SAM_TS, user: SAM, text: "lunch?" }] });
  slack.channel({ id: "C1", type: "channel", name: "bookings", messages: [{ ts: "1700000000.000200", user: SAM, text: "thread root", reply_count: 1 }] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function connected() {
  const t = convexTest(schema, modules);
  const userId = await t.run((ctx) => ctx.db.insert("users", { email: ALLOWED_EMAIL }));
  const credentials = await sealCredentials({ token: TOKEN }, `slack:${TEAM.id}`);
  const { dm, thread, accountId } = await t.run(async (ctx) => {
    const accountId = await ctx.db.insert("comma_accounts", {
      platform: "slack", externalId: TEAM.id, label: TEAM.name, selfHandles: [`slack:${MILAD}`], health: "ok", createdAt: 1, credentials,
    });
    const base = { platform: "slack" as const, accountId, isSpam: false, lastMessageAt: 1, updatedAt: 1 };
    const dm = await ctx.db.insert("comma_conversations", {
      ...base, conversationKey: "im:D1", slack: { channel: "D1" }, kind: "dm", displayName: "Sam Lee", isGroup: false,
      participants: [{ address: `slack:${SAM}`, name: null }],
    });
    const thread = await ctx.db.insert("comma_conversations", {
      ...base, conversationKey: "th:C1:1700000000.000200", slack: { channel: "C1", threadTs: "1700000000.000200", following: true }, kind: "group",
      displayName: "#bookings", rawDisplayName: "#bookings", isGroup: true, participants: [{ address: `slack:${SAM}`, name: null }],
    });
    await ctx.db.insert("comma_messages", {
      platform: "slack", accountId, conversationId: dm, guid: `D1:${SAM_TS}`, dateCreated: 1_700_000_000_000, isFromMe: false,
      sender: { address: `slack:${SAM}`, name: null }, text: "lunch?", mentions: [], edited: false, retracted: false, isGroupEvent: false,
      attachmentGuids: [], sourceVersion: 0,
    });
    return { dm, thread, accountId };
  });
  const as = t.withIdentity({ subject: `${userId}|session` });
  const run = async (clientKey: string, payload: CommaOutboxPayload, conversationId: Id<"comma_conversations"> = dm) => {
    await as.mutation(api.comma.outbox.enqueue, { clientKey, conversationId, payload });
    await settle(t);
    return await t.run(async (ctx) => (await ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", clientKey)).unique())!);
  };
  const messages = (conversationId = dm) => t.run(async (ctx) => (await ctx.db.query("comma_messages")
    .withIndex("by_conversation_date", (q) => q.eq("conversationId", conversationId)).collect()));
  const thread_ = (conversationId = dm) => as.query(api.comma.queries.listMessages, { conversationId, paginationOpts: { numItems: 50, cursor: null } });
  return { t, as, dm, thread, accountId, run, messages, thread_ };
}

/** One timer at a time, each function finished before the next fires, so a 3-minute expiry never overtakes a running drive. */
const settle = (t: { finishAllScheduledFunctions: (advance: () => void) => Promise<void> }) =>
  t.finishAllScheduledFunctions(() => vi.advanceTimersToNextTimer());
const posts = () => slack.calls.filter((call) => call.method === "chat.postMessage");
const slackDm = () => slack.channels.get("D1")!.messages;

describe("sending to Slack", () => {
  test("a send shows its bubble at once, then becomes Slack's message in one write, and Slack's own echo adds nothing", async () => {
    const { t, as, dm, run, messages } = await connected();
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "s1", conversationId: dm, payload: { kind: "send", text: "on my way <3 & co" } });
    expect((await messages()).map((row) => [row.guid, row.sendState])).toEqual([[`D1:${SAM_TS}`, undefined], [pendingGuid("s1"), "queued"]]);
    await settle(t);

    const [sent] = slackDm().slice(-1);
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.params).toMatchObject({ channel: "D1", text: "on my way &lt;3 &amp; co" });
    expect(JSON.parse(posts()[0]!.params.metadata!)).toEqual({ event_type: "comma_send", event_payload: { clientKey: "s1" } });
    expect(await run("s1", { kind: "send", text: "on my way <3 & co" })).toMatchObject({ status: "sent", resultGuid: `D1:${sent!.ts}` });
    const landed = await messages();
    expect(landed.map((row) => [row.guid, row.text, row.isFromMe, row.clientKey])).toEqual([
      [`D1:${SAM_TS}`, "lunch?", false, undefined], [`D1:${sent!.ts}`, "on my way <3 & co", true, "s1"],
    ]);
    expect(await t.run((ctx) => ctx.db.get(dm))).toMatchObject({ lastMessage: { guid: `D1:${sent!.ts}`, isFromMe: true } });

    await t.fetch("/comma/slack/events", await signedEvent(eventCallback("Ev1", { type: "message", channel: "D1", channel_type: "im", ...sent })));
    await settle(t);
    expect((await messages()).map((row) => row.guid)).toEqual([`D1:${SAM_TS}`, `D1:${sent!.ts}`]);
    expect(posts()).toHaveLength(1);
  });

  test("a reply goes into the replied message's thread, and a thread conversation's send into its own thread", async () => {
    const { run, thread, messages } = await connected();
    await run("r1", { kind: "send", text: "yes", replyToGuid: `D1:${SAM_TS}` });
    expect(posts()[0]!.params).toMatchObject({ channel: "D1", thread_ts: SAM_TS });
    expect(await run("r2", { kind: "send", text: "booked" }, thread)).toMatchObject({ status: "sent" });
    expect(posts()[1]!.params).toMatchObject({ channel: "C1", thread_ts: "1700000000.000200" });
    expect((await messages(thread)).map((row) => [row.text, row.isFromMe])).toEqual([["booked", true]]);
  });

  test("an echo that beats the receipt retires the bubble by its clientKey, and the receipt then adds nothing", async () => {
    const { t, as, dm, accountId, messages } = await connected();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await slack.fetch(input, init);
      if (String(input).endsWith("/chat.postMessage")) {
        const [echo] = slackDm().slice(-1);
        await t.action(internal.comma.slackSync.ingestEvent, {
          accountId, ref: { type: "im", channel: "D1" }, isNew: false, message: { ts: echo!.ts, user: MILAD, text: echo!.text, clientKey: "e1" },
        });
        expect((await messages()).map((row) => row.guid)).toEqual([`D1:${SAM_TS}`, `D1:${echo!.ts}`]);
      }
      return response;
    });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "e1", conversationId: dm, payload: { kind: "send", text: "hi" } });
    await settle(t);
    expect((await messages()).map((row) => [row.text, row.sendState])).toEqual([["lunch?", undefined], ["hi", undefined]]);
    expect(await t.run(async (ctx) => (await ctx.db.query("comma_outbox").collect()).map((row) => row.status))).toEqual(["sent"]);
  });
});

describe("a scheduled Slack message", () => {
  test("posts at its time through the Slack lane with no client open, and a cancelled one never posts", async () => {
    const { t, as, dm, messages } = await connected();
    const sendAt = Date.now() + 3_600_000;
    const id = await as.mutation(api.comma.scheduledSends.schedule, { conversationId: dm, sendAt, payload: { kind: "send", text: "lunch at 1" } });
    const cancelled = await as.mutation(api.comma.scheduledSends.schedule, { conversationId: dm, sendAt, payload: { kind: "send", text: "never" } });
    await as.mutation(api.comma.scheduledSends.cancel, { scheduledId: cancelled });
    vi.advanceTimersByTime(3_540_000);
    await t.finishInProgressScheduledFunctions();
    expect(posts()).toEqual([]);

    await settle(t);
    expect(Date.now()).toBeGreaterThanOrEqual(sendAt);
    expect(posts().map((call) => call.params.text)).toEqual(["lunch at 1"]);
    expect((await messages()).map((row) => [row.text, row.clientKey, row.sendState])).toEqual([["lunch?", undefined, undefined], ["lunch at 1", `scheduled-${id}`, undefined]]);
    expect(await as.query(api.comma.queries.listScheduled, {})).toEqual([]);
  });
});

describe("Slack's refusals and unknown outcomes", () => {
  test.each([
    ["an error answer", { ok: false, error: "not_in_channel" }, "Slack chat.postMessage failed: not_in_channel"],
    ["a revoked token", { ok: false, error: "invalid_auth" }, "Slack chat.postMessage failed: invalid_auth"],
  ])("%s fails the send, which the user may retry, and nothing is looked for", async (_name, answer, error) => {
    const { run, messages } = await connected();
    slack.on("chat.postMessage", () => answer);
    expect(await run("f1", { kind: "send", text: "hi" })).toMatchObject({ status: "failed", error });
    expect((await messages()).map((row) => row.sendState)).toEqual([undefined, "failed"]);
    expect(slack.calls.filter((call) => call.method === "conversations.history")).toEqual([]);
  });

  test("a rate limit is Slack refusing before it posted, so the send fails", async () => {
    const { run } = await connected();
    slack.rateLimitOnce.set("chat.postMessage", 30);
    expect(await run("f2", { kind: "send", text: "hi" })).toMatchObject({ status: "failed", error: "Slack chat.postMessage failed: ratelimited" });
  });

  /** Slack posts the message, then the answer never arrives. */
  function loseAnswers(method: string, error: () => Error | Response) {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await slack.fetch(input, init);
      if (String(input).endsWith(`/${method}`)) {
        const lost = error();
        if (lost instanceof Response) return lost;
        throw lost;
      }
      return response;
    });
  }

  test("a send that timed out after Slack posted it ends unknown, is found by its clientKey, lands once and is never posted again", async () => {
    const { t, as, dm, messages } = await connected();
    loseAnswers("chat.postMessage", () => new DOMException("The operation timed out.", "TimeoutError"));
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "u1", conversationId: dm, payload: { kind: "send", text: "see you" } });
    vi.advanceTimersToNextTimer();
    await t.finishInProgressScheduledFunctions();
    const row = () => t.run(async (ctx) => (await ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", "u1")).unique())!);
    expect(await row()).toMatchObject({ status: "unknown" });
    expect((await messages()).map((message) => [message.guid, message.sendState])).toEqual([[`D1:${SAM_TS}`, undefined], [pendingGuid("u1"), "failed"]]);

    await settle(t);
    const [sent] = slackDm().slice(-1);
    expect(await row()).toMatchObject({ status: "sent", resultGuid: `D1:${sent!.ts}` });
    expect((await row()).error).toBeUndefined();
    expect((await messages()).map((message) => [message.guid, message.text, message.sendState])).toEqual([
      [`D1:${SAM_TS}`, "lunch?", undefined], [`D1:${sent!.ts}`, "see you", undefined],
    ]);
    expect(posts()).toHaveLength(1);
    expect(slack.calls.filter((call) => call.method === "conversations.history")).toHaveLength(1);
    await expect(as.mutation(api.comma.pendingSends.retrySend, { clientKey: "u1", retryKey: "u1-again" })).rejects.toThrow("Only a send that did not go out");
  });

  test("without metadata the check finds the send by Milad's id and its exact text", async () => {
    const { run, messages } = await connected();
    slack.keepsMetadata = false;
    loseAnswers("chat.postMessage", () => new Response("upstream timeout", { status: 504 }));
    expect(await run("u2", { kind: "send", text: "a & b" })).toMatchObject({ status: "sent" });
    expect((await messages()).map((message) => [message.text, message.isFromMe, message.sendState])).toEqual([["lunch?", false, undefined], ["a & b", true, undefined]]);
    expect(posts()).toHaveLength(1);
  });

  test("a send that never reached Slack stays unknown after both checks, and nothing posts it", async () => {
    const { run, messages } = await connected();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/chat.postMessage")) throw new TypeError("fetch failed");
      return await slack.fetch(input, init);
    });
    expect(await run("u3", { kind: "send", text: "lost" })).toMatchObject({ status: "unknown" });
    expect((await messages()).map((message) => message.sendState)).toEqual([undefined, "failed"]);
    expect(slack.calls.filter((call) => call.method === "conversations.history")).toHaveLength(2);
    expect(slackDm()).toHaveLength(1);
  });

  test("the text check never takes a message another send already owns", async () => {
    const { t, as, dm, run } = await connected();
    slack.keepsMetadata = false;
    expect(await run("ok1", { kind: "send", text: "ok" })).toMatchObject({ status: "sent" });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/chat.postMessage")) throw new TypeError("fetch failed");
      return await slack.fetch(input, init);
    });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "ok2", conversationId: dm, payload: { kind: "send", text: "ok" } });
    await settle(t);
    const row = await t.run(async (ctx) => (await ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", "ok2")).unique())!);
    expect(row.status).toBe("unknown");
  });
});

describe("acting on Slack messages", () => {
  test("Milad keeps many reactions on one message; each adds and removes by Slack's emoji name", async () => {
    const { run, thread_ } = await connected();
    const target = `D1:${SAM_TS}`;
    await run("x1", { kind: "react", messageGuid: target, reaction: "emoji:👍", remove: false });
    await run("x2", { kind: "react", messageGuid: target, reaction: "emoji:🔥", remove: false });
    const reactions = async () => (await thread_()).page.find((message) => message.guid === target)!.reactions.map((r) => [r.key, r.isFromMe]);
    expect(await reactions()).toEqual([["emoji:👍", true], ["emoji:🔥", true]]);
    expect(slackDm()[0]!.reactions).toEqual([{ name: "+1", users: [MILAD] }, { name: "fire", users: [MILAD] }]);

    expect(await run("x3", { kind: "react", messageGuid: target, reaction: "emoji:👍", remove: true })).toMatchObject({ status: "sent" });
    expect(await reactions()).toEqual([["emoji:🔥", true]]);
    expect(slack.calls.filter((call) => call.method.startsWith("reactions.")).map((call) => [call.method, call.params.name, call.params.timestamp]))
      .toEqual([["reactions.add", "+1", SAM_TS], ["reactions.add", "fire", SAM_TS], ["reactions.remove", "+1", SAM_TS]]);
  });

  test("a reaction Slack already holds is done, and an emoji Comma has no Slack name for fails before any call", async () => {
    const { run } = await connected();
    slackDm()[0]!.reactions = [{ name: "heart", users: [MILAD] }];
    expect(await run("y1", { kind: "react", messageGuid: `D1:${SAM_TS}`, reaction: "emoji:❤", remove: false })).toMatchObject({ status: "sent" });
    const calls = slack.calls.length;
    expect(await run("y2", { kind: "react", messageGuid: `D1:${SAM_TS}`, reaction: "emoji:🦩", remove: false }))
      .toMatchObject({ status: "failed", error: "Slack can't send that reaction" });
    expect(slack.calls.length).toBe(calls);
  });

  test("an edit and a delete of Milad's message reach Slack and show at once", async () => {
    const { run, messages, t, dm } = await connected();
    const { resultGuid } = await run("m1", { kind: "send", text: "draft" });
    await run("m2", { kind: "edit", messageGuid: resultGuid!, text: "final <b>" });
    expect(slack.calls.find((call) => call.method === "chat.update")!.params).toMatchObject({ channel: "D1", text: "final &lt;b&gt;" });
    expect((await messages()).slice(-1)[0]).toMatchObject({ guid: resultGuid, text: "final <b>", edited: true });
    expect(await t.run((ctx) => ctx.db.get(dm))).toMatchObject({ lastMessage: { text: "final <b>" } });

    expect(await run("m3", { kind: "unsend", messageGuid: resultGuid! })).toMatchObject({ status: "sent" });
    expect((await messages()).slice(-1)[0]).toMatchObject({ guid: resultGuid, retracted: true, text: "" });
    expect(slackDm().map((message) => message.ts)).toEqual([SAM_TS]);
  });

  test("Slack refuses an edit of someone else's message, and the row fails", async () => {
    const { run } = await connected();
    expect(await run("n1", { kind: "edit", messageGuid: `D1:${SAM_TS}`, text: "nope" }))
      .toMatchObject({ status: "failed", error: "Slack chat.update failed: cant_update_message" });
  });

  test("a read marks the conversation at its newest message; a thread's read stays in Comma", async () => {
    const { as, dm, thread, t } = await connected();
    await as.mutation(api.comma.triage.markRead, { conversationId: dm, at: Date.now() });
    await settle(t);
    expect(slack.marks.get("D1")).toBe(SAM_TS);
    await as.mutation(api.comma.triage.markRead, { conversationId: thread, at: Date.now() });
    await settle(t);
    expect(slack.calls.filter((call) => call.method === "conversations.mark")).toHaveLength(1);
    expect((await t.run((ctx) => ctx.db.query("comma_outbox").collect())).map((row) => row.status)).toEqual(["sent", "sent"]);
  });
});

describe("sending attachments to Slack", () => {
  const storeBlob = (
    t: Awaited<ReturnType<typeof connected>>["t"],
    content: string,
    type: string,
  ) => t.run((ctx) => ctx.storage.store(new Blob([content], { type })));

  test("a single file uploads without Authorization on the upload URL, shares once, and lands with its attachment row", async () => {
    const { t, dm, run, messages } = await connected();
    const storageId = await storeBlob(t, "png-bytes", "image/png");
    const row = await run("att-1", {
      kind: "sendAttachment",
      storageId,
      filename: "flyer.png",
      mimeType: "image/png",
      isAudioMessage: false,
    });
    expect(row.status).toBe("sent");
    expect(row.resultGuid).toMatch(/^D1:\d+\.\d+$/);
    expect(row.result).toMatchObject({ kind: "sendAttachment", ok: true, guid: row.resultGuid });
    expect(slack.calls.filter((c) => c.method === "files.getUploadURLExternal")).toHaveLength(1);
    expect(slack.calls.filter((c) => c.method === "files.upload")).toHaveLength(1);
    expect(slack.uploadedFiles.get("F1")?.uploaded?.hadAuth).toBe(false);
    expect(slack.calls.filter((c) => c.method === "files.completeUploadExternal")).toHaveLength(1);

    const landed = (await messages()).find((m) => m.guid === row.resultGuid);
    expect(landed).toMatchObject({ isFromMe: true, text: "", clientKey: "att-1", attachmentGuids: [`${row.resultGuid}:F1`] });
    const attachments = await t.run((ctx) => ctx.db.query("comma_attachments").collect());
    expect(attachments).toMatchObject([{ guid: `${row.resultGuid}:F1`, filename: "flyer.png", mimeType: "image/png", totalBytes: 9 }]);
    expect(await t.run((ctx) => ctx.db.get(dm))).toMatchObject({ lastMessage: { guid: row.resultGuid, hasAttachments: true } });

    // Re-enqueueing with the same clientKey is idempotent and uploads nothing again.
    const callsBefore = slack.calls.length;
    expect(await run("att-1", {
      kind: "sendAttachment",
      storageId,
      filename: "flyer.png",
      mimeType: "image/png",
      isAudioMessage: false,
    })).toMatchObject({ status: "sent", resultGuid: row.resultGuid });
    expect(slack.calls.length).toBe(callsBefore);
  });

  test("multi-file PNG + ZIP + caption shares atomically in a DM and in a Slack thread", async () => {
    const { t, dm, thread, run, messages } = await connected();
    const pngId = await storeBlob(t, "png-data", "image/png");
    const zipId = await storeBlob(t, "zip-data-123", "application/zip");
    const payload = {
      kind: "sendAttachment" as const,
      storageId: pngId,
      filename: "poster.png",
      mimeType: "image/png",
      caption: "  Flyer & assets <final>  ",
      isAudioMessage: false,
      extraFiles: [{ storageId: zipId, filename: "assets.zip", mimeType: "application/zip" }],
    };

    const dmRow = await run("multi-dm", payload, dm);
    expect(dmRow.status).toBe("sent");
    const completeCalls = slack.calls.filter((c) => c.method === "files.completeUploadExternal");
    expect(completeCalls).toHaveLength(1);
    expect(completeCalls[0]!.params).toMatchObject({
      channel_id: "D1",
      initial_comment: "Flyer &amp; assets &lt;final&gt;",
    });
    expect(JSON.parse(completeCalls[0]!.params.files!)).toEqual([
      { id: "F1", title: "poster.png" },
      { id: "F2", title: "assets.zip" },
    ]);
    const dmMsg = (await messages(dm)).find((m) => m.guid === dmRow.resultGuid);
    expect(dmMsg).toMatchObject({ text: "Flyer & assets <final>", attachmentGuids: [`${dmRow.resultGuid}:F1`, `${dmRow.resultGuid}:F2`] });

    const threadRow = await run("multi-thread", payload, thread);
    expect(threadRow.status).toBe("sent");
    const threadComplete = slack.calls.filter((c) => c.method === "files.completeUploadExternal")[1]!;
    expect(threadComplete.params).toMatchObject({
      channel_id: "C1",
      thread_ts: "1700000000.000200",
      initial_comment: "Flyer &amp; assets &lt;final&gt;",
    });
    const threadMsg = (await messages(thread)).find((m) => m.guid === threadRow.resultGuid);
    expect(threadMsg).toMatchObject({ text: "Flyer & assets <final>", attachmentGuids: [`${threadRow.resultGuid}:F3`, `${threadRow.resultGuid}:F4`] });
  });

  test("failure uploading file 2 leaves completeUploadExternal uncalled and fails cleanly without partial share", async () => {
    const { t, run } = await connected();
    const pngId = await storeBlob(t, "png-data", "image/png");
    const zipId = await storeBlob(t, "zip-data", "application/zip");
    slack.failUpload = (_fileId, filename) => (filename === "assets.zip" ? new Response("storage down", { status: 503 }) : null);

    const failed = await run("fail-2", {
      kind: "sendAttachment",
      storageId: pngId,
      filename: "poster.png",
      mimeType: "image/png",
      caption: "Both files",
      isAudioMessage: false,
      extraFiles: [{ storageId: zipId, filename: "assets.zip", mimeType: "application/zip" }],
    });
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("http_503");
    expect(slack.calls.filter((c) => c.method === "files.completeUploadExternal")).toEqual([]);
    expect(slackDm()).toHaveLength(1);

    // Retry with a fresh clientKey after recovery shares both files cleanly once.
    slack.failUpload = undefined;
    const retried = await run("fail-2-retry", {
      kind: "sendAttachment",
      storageId: pngId,
      filename: "poster.png",
      mimeType: "image/png",
      caption: "Both files",
      isAudioMessage: false,
      extraFiles: [{ storageId: zipId, filename: "assets.zip", mimeType: "application/zip" }],
    });
    expect(retried.status).toBe("sent");
    expect(slack.calls.filter((c) => c.method === "files.completeUploadExternal")).toHaveLength(1);
    expect(slackDm()).toHaveLength(2);
  });

  test("an empty blob fails in phase 1 before any Slack API call", async () => {
    const { t, run } = await connected();
    const emptyId = await storeBlob(t, "", "image/png");
    const row = await run("empty-blob", {
      kind: "sendAttachment",
      storageId: emptyId,
      filename: "empty.png",
      mimeType: "image/png",
      isAudioMessage: false,
    });
    expect(row.status).toBe("failed");
    expect(row.error).toContain("missing or empty");
    expect(slack.calls).toEqual([]);
  });

  test("a file whose caption Slack rewrote is still found after a lost answer, and one with another caption isn't", async () => {
    const { t, as, dm } = await connected();
    const storageId = await storeBlob(t, "png-data", "image/png");
    const lost = async (clientKey: string, caption: string, held: string) => {
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!String(input).endsWith("/files.completeUploadExternal")) return await slack.fetch(input, init);
        const form = new URLSearchParams(String(init?.body));
        form.set("initial_comment", held);
        await slack.fetch(input, { ...init, body: form });
        return new Response("upstream timeout", { status: 504 });
      });
      await as.mutation(api.comma.outbox.enqueue, { clientKey, conversationId: dm, payload: {
        kind: "sendAttachment", storageId, filename: `${clientKey}.png`, mimeType: "image/png", caption, isAudioMessage: false,
      } });
      await settle(t);
      return await t.run(async (ctx) => (await ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", clientKey)).unique())!.status);
    };
    expect(await lost("party", "Doors at 8 \u{1F389} tickets.test/a?b=1&c=2", "Doors at 8 :tada: <http://tickets.test/a?b=1&amp;c=2|tickets.test/a?b=1&amp;c=2>")).toBe("sent");
    expect(await lost("flags", "Doors 8:30\u{1F389}\u{1F44D}\u{1F3FD} 1\uFE0F\u20E3 \u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}", "Doors 8:30:tada::+1::skin-tone-4: :one: :flag-england:")).toBe("sent");
    expect(await lost("long", "Load in at noon. ".repeat(600) + "\u{1F389}", "Load in at noon. ".repeat(600) + ":tada:")).toBe("sent");
    expect(await lost("other", "Doors 10:30:45", "Doors 10:31:45")).toBe("unknown");
  });

  test("a file upload that hangs is given up on before anything is shared", async () => {
    const { t, as, dm } = await connected();
    const storageId = await storeBlob(t, "png-data", "image/png");
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.body instanceof Blob) {
        signals.push(init.signal);
        throw new DOMException("The operation timed out.", "TimeoutError");
      }
      return await slack.fetch(input, init);
    });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "hang", conversationId: dm, payload: {
      kind: "sendAttachment", storageId, filename: "a.png", mimeType: "image/png", isAudioMessage: false,
    } });
    await settle(t);
    expect(signals).toEqual([expect.any(AbortSignal)]);
    expect(await t.run(async (ctx) => (await ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", "hang")).unique())!.status)).toBe("failed");
  });

  test("an ambiguous completeUploadExternal failure ends unknown and reconciles via findSend without re-uploading", async () => {
    const { t, as, dm, messages } = await connected();
    const pngId = await storeBlob(t, "png-data", "image/png");
    const zipId = await storeBlob(t, "zip-data", "application/zip");
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await slack.fetch(input, init);
      if (String(input).endsWith("/files.completeUploadExternal")) {
        return new Response("upstream timeout", { status: 504 });
      }
      return response;
    });

    await as.mutation(api.comma.outbox.enqueue, {
      clientKey: "unk-att",
      conversationId: dm,
      payload: {
        kind: "sendAttachment",
        storageId: pngId,
        filename: "poster.png",
        mimeType: "image/png",
        caption: "A & B",
        isAudioMessage: false,
        extraFiles: [{ storageId: zipId, filename: "assets.zip", mimeType: "application/zip" }],
      },
    });
    vi.advanceTimersToNextTimer();
    await t.finishInProgressScheduledFunctions();
    const row = () => t.run(async (ctx) => (await ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", "unk-att")).unique())!);
    expect(await row()).toMatchObject({ status: "unknown" });
    // The same picture uploaded again is the same send. Another picture under that name isn't.
    const again = async (clientKey: string, picture: string) => await as.mutation(api.comma.outbox.enqueue, {
      clientKey, conversationId: dm,
      payload: {
        kind: "sendAttachment", storageId: await storeBlob(t, picture, "image/png"), filename: "poster.png", mimeType: "image/png", caption: "A & B", isAudioMessage: false,
        extraFiles: [{ storageId: await storeBlob(t, "zip-data", "application/zip"), filename: "assets.zip", mimeType: "application/zip" }],
      },
    });
    await expect(again("unk-again", "png-data")).rejects.toThrow("Still checking whether this send went through");
    const other = await again("unk-other", "another-png");
    await t.run((ctx) => ctx.db.delete(other));

    await settle(t);
    expect(await again("unk-again", "png-data")).toBe((await row())._id);
    const [sent] = slackDm().slice(-1);
    expect(await row()).toMatchObject({ status: "sent", resultGuid: `D1:${sent!.ts}`, result: { kind: "sendAttachment", ok: true, guid: `D1:${sent!.ts}` } });
    expect(slack.calls.filter((c) => c.method === "files.completeUploadExternal")).toHaveLength(1);
    expect(slack.calls.filter((c) => c.method === "files.upload")).toHaveLength(2);
    expect(slack.calls.filter((c) => c.method === "conversations.history")).toHaveLength(1);
    const landed = (await messages()).find((m) => m.guid === `D1:${sent!.ts}`);
    expect(landed).toMatchObject({ text: "A & B", isFromMe: true, attachmentGuids: [`D1:${sent!.ts}:F1`, `D1:${sent!.ts}:F2`] });
  });

  test("delayed shares fall back to files.info, and a failing files.info never turns a confirmed share into unknown", async () => {
    const { t, run, messages } = await connected();
    const pngId = await storeBlob(t, "png-data", "image/png");
    slack.omitCompleteShares = true;

    const recovered = await run("delayed-1", {
      kind: "sendAttachment",
      storageId: pngId,
      filename: "poster.png",
      mimeType: "image/png",
      caption: "Delayed share",
      isAudioMessage: false,
    });
    expect(recovered.status).toBe("sent");
    expect(recovered.resultGuid).toMatch(/^D1:\d+\.\d+$/);
    expect(slack.calls.filter((c) => c.method === "files.info")).toHaveLength(1);
    expect((await messages()).find((m) => m.guid === recovered.resultGuid)).toMatchObject({ text: "Delayed share" });

    slack.on("files.info", () => ({ ok: false, error: "file_not_found" }));
    const withoutTs = await run("delayed-2", {
      kind: "sendAttachment",
      storageId: pngId,
      filename: "poster2.png",
      mimeType: "image/png",
      isAudioMessage: false,
    });
    expect(withoutTs.status).toBe("sent");
    expect(withoutTs.result).toEqual({ kind: "sendAttachment", ok: true });
    expect(withoutTs.resultGuid).toBeUndefined();
  });
});
