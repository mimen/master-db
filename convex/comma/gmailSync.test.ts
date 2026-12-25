import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ALLOWED_EMAIL } from "../_lib/authed";
import crons from "../crons";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { ALIAS, FakeGmail, MAILBOX, PUSH_TOPIC, pushBody, stubGmailEnv, type FakeMail } from "./fakeGmail.vitest";
import { decodeGmailAttachment } from "./gmailFileDownload";
import { parseGmailMessage, type RawGmailMessage } from "./gmailMessage";
import { resetGoogleCertsCache } from "./gmailPush";
import { GMAIL_SCOPES } from "./googleAuth";

// A wait inside a sync moves the clock and returns, so how far a sync gets never depends on how fast this machine is.
vi.mock("../_lib/sleep", () => ({ sleep: async (ms: number) => { vi.setSystemTime(Date.now() + ms); } }));

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);
const DAY = 86_400_000;
const SAM = "sam@example.com";

let google: FakeGmail;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: Date.now() });
  stubGmailEnv();
  google = new FakeGmail().install();
});
afterEach(() => {
  resetGoogleCertsCache();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const inbound = (id: string, threadId: string, from: string, overrides: Partial<FakeMail> & { subject?: string } = {}): Omit<FakeMail, "internalDate"> => ({
  id, threadId, labelIds: ["INBOX", "UNREAD"],
  headers: { From: from, To: MAILBOX, Subject: overrides.subject ?? `About ${threadId}`, ...overrides.headers },
  text: `Hello from ${threadId}`, ...overrides,
});

/** Sam is a person Comma knows, by an iMessage handle that is his email. */
async function setup() {
  const t = convexTest(schema, modules);
  const userId = await t.run(async (ctx) => {
    const person = await ctx.db.insert("people", {
      display_name: "Sam Lee", normalized_phones: [], normalized_emails: [SAM], identity_count: 1, message_count: 0,
      is_self: false, auto_clustered: false, created_at: "x", updated_at: "x",
    });
    await ctx.db.insert("identities", { person_id: person, kind: "imessage", value: SAM, normalized: SAM, source: "manual",
      is_self: false, message_count: 0, chat_count: 0, created_at: "x", updated_at: "x" });
    return await ctx.db.insert("users", { email: ALLOWED_EMAIL });
  });
  return { t, as: t.withIdentity({ subject: `${userId}|session` }) };
}
type T = Awaited<ReturnType<typeof setup>>["t"];
type As = Awaited<ReturnType<typeof setup>>["as"];

/**
 * Runs scheduled functions one at a time. convex-test 0.0.38 lets an action's storage.store write into whichever
 * transaction another concurrently running function holds, so two at once (a backfill and a file download) can
 * drop a download. Ends once no job is pending: a job whose timer fired stays pending until its callback starts.
 */
async function settle(t: T): Promise<void> {
  for (let round = 0; round < 200; round++) {
    await t.finishAllScheduledFunctions(() => vi.advanceTimersToNextTimer());
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    if (!jobs.some((job) => job.state.kind === "pending" || job.state.kind === "inProgress")) return;
  }
}

/** Settings' Connect through Google's consent; connecting starts the backfill and the watch, run to the end here. */
async function connect(t: T, as: As) {
  const authorize = new URL(await as.action(api.comma.googleAuth.startGmailConnect, {}));
  const [stored] = await t.run((ctx) => ctx.db.query("comma_oauth_states").collect());
  google.codes.set("code", { verifier: stored!.verifier, scope: GMAIL_SCOPES.join(" ") });
  await t.fetch(`/comma/oauth/google/callback?code=code&state=${authorize.searchParams.get("state")}`, { method: "GET" });
  await settle(t);
  return (await t.run((ctx) => ctx.db.query("comma_accounts").withIndex("by_platform_externalId", (q) => q.eq("platform", "gmail")).unique()))!;
}

const threads = (t: T) => t.run(async (ctx) => (await ctx.db.query("comma_conversations").collect()).filter((row) => row.platform === "gmail"));
const thread = async (t: T, threadId: string) => (await threads(t)).find((row) => row.gmail?.threadId === threadId);
const stateOf = (t: T, conversationId: string) => t.run((ctx) => ctx.db.query("comma_conversation_state").collect())
  .then((rows) => rows.find((row) => row.conversationId === conversationId));
const clears = (t: T) => t.run((ctx) => ctx.db.query("comma_triage_events").collect()).then((rows) => rows.filter((row) => row.reason === "dismiss"));
const fullReads = (threadId: string) => google.gmailCalls(`/threads/${threadId}`).filter((call) => call.url.searchParams.get("format") === "full");

const push = async (t: T, token?: string, body = pushBody()) =>
  await t.fetch("/comma/gmail/push", { method: "POST", body, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });

/** A mailbox: Sam's reply with a script and a tracking pixel, a newsletter, a stranger, and archived mail. */
function seedMailbox() {
  google.pageSize = 2;
  google.deliver(inbound("m1", "t-sam", `Sam Lee <${SAM}>`, {
    subject: "Doors", text: "Yes, 8 works.\n\nOn Fri Milad wrote:\n> Doors at 8?",
    html: '<div>Yes, 8 works.<img src="https://track.test/o.gif" width="1" height="1"><script>alert(1)</script></div><div class="gmail_quote">Doors at 8?</div>',
    internalDate: Date.now() - 2 * DAY,
  }));
  google.deliver(inbound("m2", "t-news", "AUF Weekly <news@list.test>", { headers: { "List-Unsubscribe": "<https://list.test/u>" }, snippet: "This week &amp; more" }));
  google.deliver(inbound("m3", "t-stranger", "Pat <pat@nowhere.test>", { internalDate: Date.now() - DAY }));
  google.deliver(inbound("m4", "t-old-sam", `Sam Lee <${SAM}>`, { labelIds: [], internalDate: Date.now() - 10 * DAY }));
  google.deliver(inbound("m5", "t-old-stranger", "Lee <lee@nowhere.test>", { labelIds: [], internalDate: Date.now() - 10 * DAY }));
  google.deliver(inbound("m6", "t-ancient-sam", `Sam Lee <${SAM}>`, { labelIds: [], internalDate: Date.now() - 120 * DAY }));
}

describe("the backfill", () => {
  test("reads the inbox and 90 days of threads with people, across pages, and settles archived ones quietly", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    const kept = (await threads(t)).map((row) => row.gmail!.threadId).sort();
    expect(kept).toEqual(["t-news", "t-old-sam", "t-sam", "t-stranger"]);
    expect(google.gmailCalls("/threads").filter((call) => call.url.pathname.endsWith("/threads")).length).toBeGreaterThan(2);
    const archived = (await thread(t, "t-old-sam"))!;
    expect(archived.gmail).toMatchObject({ inInbox: false, bulk: false });
    expect((await stateOf(t, archived._id))?.dismissedUnrespondedGuid).toBe("m4");
    // Nothing the backfill found counts as cleared today.
    expect(await clears(t)).toEqual([]);
    expect((await stateOf(t, (await thread(t, "t-sam"))!._id))?.dismissedUnrespondedGuid).toBeUndefined();
  });

  test("a page whose read fails once is read again, and the backfill still finishes", async () => {
    seedMailbox();
    let dropped = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (/\/threads\/t-sam\b/.test(String(input)) && dropped++ === 0) throw new TypeError("error decoding response body");
      return await google.fetch(input, init);
    });
    const { t, as } = await setup();
    await connect(t, as);
    expect(dropped).toBeGreaterThan(1);
    expect((await threads(t)).map((row) => row.gmail!.threadId).sort()).toEqual(["t-news", "t-old-sam", "t-sam", "t-stranger"]);
  });

  test("a backfill waits out a rate limit however long it lasts, and still finishes", async () => {
    seedMailbox();
    let refused = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (/\/threads\?/.test(String(input)) && refused < 30) {
        refused++;
        return Response.json({ error: { status: "RESOURCE_EXHAUSTED" } }, { status: 429 });
      }
      return await google.fetch(input, init);
    });
    const { t, as } = await setup();
    const started = Date.now();
    await connect(t, as);
    expect(refused).toBe(30);
    expect((await threads(t)).map((row) => row.gmail!.threadId).sort()).toEqual(["t-news", "t-old-sam", "t-sam", "t-stranger"]);
    // Ten quick waits, then ten minutes at a time, so a used-up quota isn't hammered.
    expect(Date.now() - started).toBeGreaterThan(3 * 60 * 60_000);
  });

  test("a person's mail keeps its subject, thread and new content for models, and its HTML cleaned", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    const [message] = await t.run((ctx) => ctx.db.query("comma_messages").filter((q) => q.eq(q.field("guid"), "m1")).collect());
    expect(message).toMatchObject({
      platform: "gmail", isFromMe: false, sender: { address: SAM, name: "Sam Lee" }, subject: "Doors", threadRef: "t-sam", modelText: "Yes, 8 works.",
      gmail: { from: { address: SAM, name: "Sam Lee" }, to: [{ address: MAILBOX, name: null }], bulk: false },
    });
    expect(message!.text).toContain("Doors at 8?");
    expect(message!.gmail!.html).toContain("Yes, 8 works.");
    expect(message!.gmail!.html).not.toMatch(/script|alert|track\.test/);
    expect((await thread(t, "t-sam"))).toMatchObject({ kind: "emailThread", isGroup: true, participants: [{ address: SAM, name: null }],
      gmail: { subject: "Doors", inInbox: true, bulk: false }, lastMessage: { guid: "m1", isFromMe: false } });
  });

  test("a newsletter is bulk, read as headers only, and makes no identity", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    expect((await thread(t, "t-news"))!.gmail).toMatchObject({ bulk: true, inInbox: true });
    expect(fullReads("t-news")).toEqual([]);
    expect(fullReads("t-sam").length).toBe(1);
    const [news] = await t.run((ctx) => ctx.db.query("comma_messages").filter((q) => q.eq(q.field("guid"), "m2")).collect());
    expect(news).toMatchObject({ text: "This week & more", gmail: { bulk: true } });
    expect(news!.gmail!.html).toBeUndefined();
    const identities = await t.run((ctx) => ctx.db.query("identities").withIndex("by_kind_normalized", (q) => q.eq("kind", "email")).collect());
    expect(identities.map((identity) => identity.normalized).sort()).toEqual(["pat@nowhere.test", SAM]);
  });

  test("a sender is an email identity, joined to the person with exactly that address; a stranger stays unlinked", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    const email = await t.run((ctx) => ctx.db.query("identities").withIndex("by_kind_normalized", (q) => q.eq("kind", "email")).collect());
    const sam = await t.run((ctx) => ctx.db.query("people").first());
    expect(email.find((identity) => identity.normalized === SAM)).toMatchObject({ person_id: sam!._id, display_name: "Sam Lee", source: "gmail" });
    expect(email.find((identity) => identity.normalized === "pat@nowhere.test")?.person_id).toBeUndefined();
  });

  test("runs again without writing anything twice", async () => {
    seedMailbox();
    const { t, as } = await setup();
    const account = await connect(t, as);
    const before = await t.run((ctx) => ctx.db.query("comma_messages").collect());
    await t.action(internal.comma.gmailSync.startBackfill, { accountId: account._id, resync: false });
    await settle(t);
    expect(await t.run((ctx) => ctx.db.query("comma_messages").collect())).toHaveLength(before.length);
    expect(await threads(t)).toHaveLength(4);
    expect(await clears(t)).toEqual([]);
  });

  test("email stays out of the Messages list; Today takes only the People lens, a known sender owed a reply", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    const listed = await as.query(api.comma.queries.listConversations, { paginationOpts: { numItems: 50, cursor: null } });
    expect(listed.page).toEqual([]);
    const sam = (await thread(t, "t-sam"))!;
    const candidates = async () => (await t.mutation(internal.comma.today.todayCandidates, { cursor: null, numItems: 50 })).page;
    expect((await candidates()).map((row) => [row.conversationId, row.platform, row.state, row.unreadCount])).toEqual([[sam._id, "gmail", "needsYou", 1]]);

    google.relabel("t-sam", { remove: ["INBOX"] });
    await push(t, await google.oidcToken());
    await settle(t);
    expect(await candidates()).toEqual([]);
  });

  test("a thread is unread while Gmail labels a message UNREAD; reading it in Gmail clears it", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    const sam = (await thread(t, "t-sam"))!;
    const view = () => as.query(api.comma.queries.getConversation, { conversationId: sam._id });
    expect(await view()).toMatchObject({ unreadCount: 1, flags: { unread: true } });
    google.relabel("t-sam", { remove: ["UNREAD"] });
    await push(t, await google.oidcToken());
    await settle(t);
    const read = await view();
    expect(read?.unreadCount).toBeUndefined();
    expect(read?.flags?.unread).toBeUndefined();
  });
});

describe("Gmail push", () => {
  test("a push with Google's token for the subscription's service account lands new mail at once", async () => {
    const { t, as } = await setup();
    await connect(t, as);
    google.deliver(inbound("m7", "t-new", `Sam Lee <${SAM}>`, { subject: "Tonight" }));
    const response = await push(t, await google.oidcToken());
    expect(response.status).toBe(204);
    await settle(t);
    expect((await thread(t, "t-new"))).toMatchObject({ gmail: { subject: "Tonight", inInbox: true }, lastMessage: { guid: "m7" } });
    const [status] = await t.run((ctx) => ctx.db.query("comma_bridge_state").collect());
    expect(status).toMatchObject({ connected: true, capabilities: { executor: "gmail" } });
  });

  test("refuses a missing, forged, expired or misaddressed token before reading anything", async () => {
    const { t, as } = await setup();
    await connect(t, as);
    google.deliver(inbound("m7", "t-new", `Sam Lee <${SAM}>`));
    const forger = new FakeGmail();
    const refused = [
      undefined,
      "not.a.jwt",
      await google.oidcToken({}, forger),
      await google.oidcToken({ aud: "https://elsewhere.test/comma/gmail/push" }),
      await google.oidcToken({ email: "someone@else.iam.gserviceaccount.com" }),
      await google.oidcToken({ email_verified: false }),
      await google.oidcToken({ iss: "https://evil.test" }),
      await google.oidcToken({ exp: Math.floor(Date.now() / 1000) - 3600 }),
    ];
    for (const token of refused) expect((await push(t, token)).status).toBe(401);
    await settle(t);
    expect(await thread(t, "t-new")).toBeUndefined();
  });

  test("a push for a mailbox Comma does not hold is acknowledged and does nothing", async () => {
    const { t, as } = await setup();
    await connect(t, as);
    google.deliver(inbound("m7", "t-new", `Sam Lee <${SAM}>`));
    expect((await push(t, await google.oidcToken(), pushBody("someone@else.test"))).status).toBe(204);
    expect((await push(t, await google.oidcToken(), "{}")).status).toBe(204);
    await settle(t);
    expect(await thread(t, "t-new")).toBeUndefined();
  });

  test("connecting watches the topic; the daily cron renews; Disconnect stops it", async () => {
    const { t, as } = await setup();
    const account = await connect(t, as);
    expect(google.watches).toEqual([{ topicName: PUSH_TOPIC }]);
    await t.action(internal.comma.gmailSync.renewWatches, {});
    expect(google.watches).toHaveLength(2);
    await as.action(api.comma.googleAuth.disconnectGmail, { accountId: account._id });
    expect(google.stopped).toBe(true);
    await t.action(internal.comma.gmailSync.renewWatches, {});
    expect(google.watches).toHaveLength(2);
  });
});

describe("archive in both directions, from Gmail", () => {
  test("archiving in Gmail settles the thread and counts as cleared; moving it back unsettles it", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    const sam = (await thread(t, "t-sam"))!;
    google.relabel("t-sam", { remove: ["INBOX"] });
    await push(t, await google.oidcToken());
    await settle(t);
    expect((await stateOf(t, sam._id))?.dismissedUnrespondedGuid).toBe("m1");
    expect((await clears(t)).map((event) => event.messageGuid)).toEqual(["m1"]);
    expect((await thread(t, "t-sam"))!.gmail!.inInbox).toBe(false);

    google.relabel("t-sam", { add: ["INBOX"] });
    await push(t, await google.oidcToken());
    await settle(t);
    expect((await stateOf(t, sam._id))?.dismissedUnrespondedGuid).toBeUndefined();
    expect(await clears(t)).toEqual([]);
  });

  test("a thread read from before an archive, written after it, leaves the thread archived", async () => {
    seedMailbox();
    const { t, as } = await setup();
    const account = await connect(t, as);
    const before = await (await google.fetch("https://gmail.googleapis.com/gmail/v1/users/me/threads/t-sam?format=full",
      { headers: { Authorization: `Bearer ${google.accessToken}` } })).json() as { historyId: string; messages: RawGmailMessage[] };
    google.relabel("t-sam", { remove: ["INBOX"] });
    await push(t, await google.oidcToken());
    await settle(t);
    const sam = (await thread(t, "t-sam"))!;
    expect(sam.gmail!.inInbox).toBe(false);

    await t.mutation(internal.comma.gmailSync.ingestThread, { accountId: account._id, threadId: "t-sam", historyId: before.historyId, quiet: false,
      messages: before.messages.map((raw) => parseGmailMessage(raw)) });
    expect((await thread(t, "t-sam"))!.gmail!.inInbox).toBe(false);
    expect((await stateOf(t, sam._id))?.dismissedUnrespondedGuid).toBe("m1");
  });

  test("a new message reopens an archived thread on its own", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    const old = (await thread(t, "t-old-sam"))!;
    google.deliver(inbound("m8", "t-old-sam", `Sam Lee <${SAM}>`));
    await push(t, await google.oidcToken());
    await settle(t);
    const view = await as.query(api.comma.queries.getConversation, { conversationId: old._id });
    expect(view?.flags?.unresponded).toBe(true);
  });
});

describe("history sync", () => {
  test("mail sent from an alias is the user's, and replying lifts a thread out of bulk", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    google.deliver({ id: "m9", threadId: "t-news", labelIds: ["SENT"], headers: { From: `Milad <${ALIAS}>`, To: "news@list.test", Subject: "Re: AUF Weekly" }, text: "Unsubscribe me" });
    await push(t, await google.oidcToken());
    await settle(t);
    expect((await thread(t, "t-news"))).toMatchObject({ gmail: { bulk: false }, lastMessage: { guid: "m9", isFromMe: true } });
  });

  test("a message Gmail no longer has is retracted, and a deleted thread drops its preview", async () => {
    seedMailbox();
    google.deliver(inbound("m1b", "t-sam", `Sam Lee <${SAM}>`, { text: "Second note", internalDate: Date.now() }));
    const { t, as } = await setup();
    await connect(t, as);
    expect((await thread(t, "t-sam"))!.lastMessage?.guid).toBe("m1b");

    google.mail.splice(google.mail.findIndex((message) => message.id === "m1"), 1);
    google.historyId += 1;
    google.history.push({ id: google.historyId, threadId: "t-sam" });
    await push(t, await google.oidcToken());
    await settle(t);
    const messages = await t.run((ctx) => ctx.db.query("comma_messages").collect());
    expect(messages.find((message) => message.guid === "m1")).toMatchObject({ retracted: true, text: "" });
    expect(messages.find((message) => message.guid === "m1b")!.retracted).toBe(false);
    expect((await thread(t, "t-sam"))!.lastMessage?.guid).toBe("m1b");

    const kept = google.mail.filter((message) => message.threadId !== "t-sam");
    google.mail.splice(0, google.mail.length, ...kept);
    google.historyId += 1;
    google.history.push({ id: google.historyId, threadId: "t-sam" });
    await push(t, await google.oidcToken());
    await settle(t);
    const after = await t.run((ctx) => ctx.db.query("comma_messages").collect());
    expect(after.find((message) => message.guid === "m1b")).toMatchObject({ retracted: true, text: "" });
    expect((await thread(t, "t-sam"))!.lastMessage).toBeUndefined();
  });

  test("reconnecting goes on from where the mailbox stopped, so mail trashed while it was disconnected leaves the inbox", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    expect((await thread(t, "t-sam"))!.gmail).toMatchObject({ inInbox: true });
    google.relabel("t-sam", { add: ["TRASH"], remove: ["INBOX"] });
    google.deliver(inbound("m-gap", "t-gap", `Sam Lee <${SAM}>`));
    await connect(t, as);
    await t.action(internal.comma.gmailSync.backstop, {});
    await settle(t);
    expect((await thread(t, "t-sam"))!.gmail).toMatchObject({ inInbox: false });
    expect((await thread(t, "t-gap"))?.lastMessage?.guid).toBe("m-gap");
  });

  test("reconnecting after Gmail forgot the cursor reads 90 days again and clears what left the inbox since", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    google.relabel("t-sam", { add: ["TRASH"], remove: ["INBOX"] });
    google.deliver(inbound("m-gap", "t-gap", `Sam Lee <${SAM}>`, { labelIds: [], internalDate: Date.now() - 5 * DAY }));
    google.forgetBefore = google.historyId + 1;
    google.historyId += 5;
    await connect(t, as);
    await t.action(internal.comma.gmailSync.backstop, {});
    await settle(t);
    expect((await thread(t, "t-sam"))!.gmail).toMatchObject({ inInbox: false });
    // Archived mail from the gap is in the 90 days, which a resync of the inbox alone would miss.
    expect((await thread(t, "t-gap"))?.lastMessage?.guid).toBe("m-gap");
  });

  test("a cursor Gmail has forgotten resyncs the inbox quietly and moves the cursor on", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    google.deliver(inbound("m10", "t-late", "Pat <pat@nowhere.test>"));
    google.relabel("t-stranger", { remove: ["INBOX"] });
    google.forgetBefore = google.historyId + 1;
    await push(t, await google.oidcToken());
    await settle(t);
    expect((await thread(t, "t-late"))?.lastMessage?.guid).toBe("m10");
    expect((await thread(t, "t-stranger"))!.gmail).toMatchObject({ inInbox: false });
    const cursor = await t.run((ctx) => ctx.db.query("comma_sync_state").withIndex("by_key", (q) => q.eq("key", "gmail:history")).unique());
    expect(Number(cursor!.cursor)).toBe(google.historyId);
  });

  /** The stored history cursor, and the threads noted as unreadable. */
  const syncState = async (t: T) => {
    const rows = await t.run((ctx) => ctx.db.query("comma_sync_state").collect());
    const cursor = (key: string) => rows.find((row) => row.key === key)?.cursor;
    return { history: Number(cursor("gmail:history")), unreadable: Object.keys(JSON.parse(cursor("gmail:unreadable") ?? "{}") as object) };
  };
  /** Answers thread reads through `gate`, which may refuse one or let time pass; everything else is the fake's. */
  const gateThreads = (gate: (threadId: string) => Response | undefined) => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const threadId = /\/threads\/([^/?]+)/.exec(String(input))?.[1];
      return (threadId && gate(threadId)) || await google.fetch(input, init);
    });
  };
  /** Google's real limit: 6,000 units a minute, a thread read costing 40, or 120 with its bodies. Counts the calls it refuses. */
  const meterQuota = (limit = 6_000) => {
    const spent = new Map<number, number>();
    let refused = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.host !== "gmail.googleapis.com") return await google.fetch(input, init);
      const cost = /\/threads\/[^/]+$/.test(url.pathname) ? (url.searchParams.get("format") === "full" ? 120 : 40) : /\/threads$/.test(url.pathname) ? 10 : 2;
      const minute = Math.floor(Date.now() / 60_000);
      const next = (spent.get(minute) ?? 0) + cost;
      if (next > limit) {
        refused++;
        return Response.json({ error: { status: "RESOURCE_EXHAUSTED" } }, { status: 429 });
      }
      spent.set(minute, next);
      vi.setSystemTime(Date.now() + 150);
      return await google.fetch(input, init);
    });
    return { refused: () => refused };
  };
  const cleanup = (count: number) => {
    for (let i = 0; i < count; i++) google.relabel(`t-kept-${i}`, { add: ["Sorted"] });
  };
  /** Threads Comma holds, whose bodies it has read. */
  const holdThreads = (count: number) => {
    for (let i = 0; i < count; i++) google.deliver(inbound(`kept-${i}`, `t-kept-${i}`, `Sam Lee <${SAM}>`, { internalDate: Date.now() - 2 * DAY }));
  };

  test("mail that arrives behind a long backlog shows up before the backlog is through", async () => {
    holdThreads(60);
    const { t, as } = await setup();
    await connect(t, as);
    cleanup(60);
    google.deliver(inbound("m-new", "t-new", `Sam Lee <${SAM}>`));
    // Every read of the backlog is refused, so only what doesn't wait for it can arrive.
    gateThreads((threadId) => threadId.startsWith("t-kept") ? Response.json({ error: { status: "RESOURCE_EXHAUSTED" } }, { status: 429 }) : undefined);
    await t.action(internal.comma.gmailSync.backstop, {});
    expect((await thread(t, "t-new"))?.lastMessage?.guid).toBe("m-new");
    expect((await syncState(t)).history).toBeLessThan(google.historyId);
    gateThreads(() => undefined);
    await settle(t);
    expect((await syncState(t)).history).toBe(google.historyId);
  });

  test("a cleanup of hundreds of threads is worked through under Google's limit, and moved labels read no bodies", async () => {
    holdThreads(300);
    const { t, as } = await setup();
    await connect(t, as);
    const quota = meterQuota();
    const before = google.gmailCalls("/threads/").filter((call) => call.url.searchParams.get("format") === "full").length;
    cleanup(300);
    await t.action(internal.comma.gmailSync.backstop, {});
    await settle(t);
    expect((await syncState(t)).history).toBe(google.historyId);
    expect(quota.refused()).toBe(0);
    expect(google.gmailCalls("/threads/").filter((call) => call.url.searchParams.get("format") === "full").length).toBe(before);
  }, 20_000);

  test("a burst of pushes runs one sync at a time, reads no thread twice, and still sees what the last push was about", async () => {
    holdThreads(30);
    const { t, as } = await setup();
    const account = await connect(t, as);
    cleanup(30);
    const asked = google.gmailCalls("/threads/t-kept-").length;
    const runs = Array.from({ length: 10 }, () => t.action(internal.comma.gmailSync.sync, { accountId: account._id }));
    google.deliver(inbound("m-last", "t-last", `Sam Lee <${SAM}>`));
    await Promise.all(runs);
    await settle(t);
    expect(google.gmailCalls("/threads/t-kept-").length - asked).toBe(30);
    expect((await thread(t, "t-last"))?.lastMessage?.guid).toBe("m-last");
    expect((await syncState(t)).history).toBe(google.historyId);
  });

  test("a sync that died frees its mailbox after a few minutes", async () => {
    const { t, as } = await setup();
    const account = await connect(t, as);
    expect(await t.mutation(internal.comma.gmailSync.beginSync, { accountId: account._id })).not.toBeNull();
    google.deliver(inbound("m-late", "t-late", `Sam Lee <${SAM}>`));
    await t.action(internal.comma.gmailSync.backstop, {});
    expect(await thread(t, "t-late")).toBeUndefined();
    vi.setSystemTime(Date.now() + 8 * 60_000);
    await t.action(internal.comma.gmailSync.backstop, {});
    expect((await thread(t, "t-late"))?.lastMessage?.guid).toBe("m-late");
    await settle(t);
  });

  test("a sync stops itself after a few minutes and keeps its place, so new mail behind a long backlog arrives", async () => {
    const { t, as } = await setup();
    await connect(t, as);
    // A cleanup in Gmail relabels hundreds of old threads, then Sam writes.
    for (let i = 0; i < 200; i++) google.deliver(inbound(`old-${i}`, `t-old-${i}`, "Pat <pat@nowhere.test>", { labelIds: [], internalDate: Date.now() - 400 * DAY }));
    google.deliver(inbound("m-new", "t-new", `Sam Lee <${SAM}>`));
    gateThreads(() => void vi.setSystemTime(Date.now() + 5_000));
    const started = Date.now();
    await t.action(internal.comma.gmailSync.backstop, {});
    expect(Date.now() - started).toBeLessThan(6 * 60_000);
    expect((await syncState(t)).history).toBeLessThan(google.historyId);
    // The rest needs no push and no backstop: each run starts the next.
    await settle(t);
    expect((await thread(t, "t-new"))?.lastMessage?.guid).toBe("m-new");
    expect((await syncState(t)).history).toBe(google.historyId);
  });

  test("a thread a cleanup changed several times is read once, and a change after that read is read again", async () => {
    const { t, as } = await setup();
    await connect(t, as);
    for (let i = 0; i < 40; i++) google.deliver(inbound(`old-${i}`, `t-old-${i}`, "Pat <pat@nowhere.test>", { labelIds: [], internalDate: Date.now() - 400 * DAY }));
    for (const label of ["Receipts", "Sorted", "Done"]) for (let i = 0; i < 40; i++) google.relabel(`t-old-${i}`, { add: [label] });
    // Sam writes in a thread the sync has already read, while it is still working through the rest.
    let replied = false;
    google.deliver(inbound("m-early", "t-early", `Sam Lee <${SAM}>`, { internalDate: Date.now() - DAY }));
    google.history.sort((a, b) => Number(b.threadId === "t-early") - Number(a.threadId === "t-early")).forEach((entry, i) => { entry.id = google.historyId - google.history.length + i + 1; });
    gateThreads((threadId) => {
      if (threadId === "t-old-39" && !replied) {
        replied = true;
        google.deliver(inbound("m-reply", "t-early", `Sam Lee <${SAM}>`));
      }
      return undefined;
    });
    await t.action(internal.comma.gmailSync.backstop, {});
    expect((await thread(t, "t-early"))?.lastMessage?.guid).toBe("m-reply");
    const reads = Array.from({ length: 40 }, (_, i) => google.gmailCalls("/threads/").filter((call) => call.url.pathname.endsWith(`/t-old-${i}`)).length);
    expect(Math.max(...reads)).toBe(1);
  });

  test("a rate limit partway keeps what the sync has read, and the next sync goes on from there", async () => {
    const { t, as } = await setup();
    await connect(t, as);
    for (let i = 0; i < 60; i++) google.deliver(inbound(`old-${i}`, `t-old-${i}`, "Pat <pat@nowhere.test>", { labelIds: [], internalDate: Date.now() - 400 * DAY }));
    google.deliver(inbound("m-new", "t-new", `Sam Lee <${SAM}>`));
    let left = 0;
    gateThreads(() => left-- > 0 ? undefined : Response.json({ error: { status: "RESOURCE_EXHAUSTED" } }, { status: 429 }));
    for (let run = 0; run < 4; run++) {
      left = 40;
      await t.action(internal.comma.gmailSync.backstop, {}).catch(() => undefined);
    }
    left = Infinity;
    await settle(t);
    expect((await thread(t, "t-new"))?.lastMessage?.guid).toBe("m-new");
    // A rate limit says nothing about the thread it hit.
    expect(await syncState(t)).toEqual({ history: google.historyId, unreadable: [] });
  });

  test("a thread that cannot be read is noted and passed over, and read once Gmail serves it", async () => {
    const { t, as } = await setup();
    await connect(t, as);
    google.deliver(inbound("m-bad", "t-bad", `Sam Lee <${SAM}>`));
    google.deliver(inbound("m-behind", "t-behind", `Sam Lee <${SAM}>`));
    let broken = true;
    gateThreads((threadId) => broken && threadId === "t-bad" ? Response.json({ error: { status: "INTERNAL" } }, { status: 500 }) : undefined);
    await t.action(internal.comma.gmailSync.backstop, {}).catch(() => undefined);
    expect((await thread(t, "t-behind"))?.lastMessage?.guid).toBe("m-behind");
    expect(await syncState(t)).toEqual({ history: google.historyId, unreadable: ["t-bad"] });

    broken = false;
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await t.action(internal.comma.gmailSync.backstop, {});
    expect((await thread(t, "t-bad"))?.lastMessage?.guid).toBe("m-bad");
    expect((await syncState(t)).unreadable).toEqual([]);
  });

  test("a thread that fails once and then reads still gets a change made later in the same run", async () => {
    holdThreads(60);
    const { t, as } = await setup();
    await connect(t, as);
    google.deliver(inbound("m-odd", "t-odd", `Sam Lee <${SAM}>`));
    cleanup(60);
    // It fails among the newest mail and again at its own change. It reads among the newest mail before the second page,
    // and is archived in Gmail while the sync works through that page.
    let failures = 2;
    let archived = false;
    gateThreads((threadId) => {
      if (threadId === "t-odd" && failures > 0) {
        failures--;
        return Response.json({ error: { status: "INTERNAL" } }, { status: 500 });
      }
      if (threadId === "t-kept-40" && !archived) {
        archived = true;
        google.relabel("t-odd", { remove: ["INBOX"] });
      }
      return undefined;
    });
    await t.action(internal.comma.gmailSync.backstop, {});
    await settle(t);
    expect(archived).toBe(true);
    expect((await thread(t, "t-odd"))!.gmail).toMatchObject({ inInbox: false });
    expect(await syncState(t)).toEqual({ history: google.historyId, unreadable: [] });
  });

  test("a thread that keeps failing through a long backlog is tried again in minutes, not hours", async () => {
    holdThreads(60);
    const { t, as } = await setup();
    await connect(t, as);
    for (let i = 0; i < 60; i++) {
      google.relabel(`t-kept-${i}`, { add: ["Sorted"] });
      google.relabel("t-kept-0", { add: [`Label ${i}`] });
    }
    let broken = true;
    gateThreads((threadId) => broken && threadId === "t-kept-0" ? Response.json({ error: { status: "INTERNAL" } }, { status: 500 }) : undefined);
    await t.action(internal.comma.gmailSync.backstop, {});
    expect((await syncState(t)).unreadable).toEqual(["t-kept-0"]);
    broken = false;
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await t.action(internal.comma.gmailSync.backstop, {});
    expect((await syncState(t)).unreadable).toEqual([]);
  });

  test("a rate limit that lasts for minutes is asked about once a minute", async () => {
    const { t, as } = await setup();
    await connect(t, as);
    google.deliver(inbound("m-new", "t-new", `Sam Lee <${SAM}>`));
    const liftsAt = Date.now() + 12 * 60_000;
    let refused = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      vi.setSystemTime(Date.now() + 150);
      if (Date.now() >= liftsAt) return await google.fetch(input, init);
      refused++;
      return Response.json({ error: { status: "RESOURCE_EXHAUSTED" } }, { status: 429 });
    });
    await t.action(internal.comma.gmailSync.backstop, {});
    await settle(t);
    expect(refused).toBeLessThan(20);
    expect((await thread(t, "t-new"))?.lastMessage?.guid).toBe("m-new");
  });

  test("a backfill leaves most of Google's limit to new mail and replies", async () => {
    holdThreads(60);
    const quota = meterQuota(1_500);
    const { t, as } = await setup();
    await connect(t, as);
    expect(await threads(t)).toHaveLength(60);
    expect(quota.refused()).toBe(0);
  });

  test("connecting starts the backfill even when Gmail refuses its first call", async () => {
    seedMailbox();
    let asked = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
      // Google's consent reads the profile first, the backfill second.
      new URL(String(input)).pathname.endsWith("/profile") && ++asked === 2 ? Response.json({ error: { status: "INTERNAL" } }, { status: 500 }) : await google.fetch(input, init));
    const { t, as } = await setup();
    await connect(t, as);
    expect(asked).toBeGreaterThan(2);
    expect((await threads(t)).map((row) => row.gmail!.threadId).sort()).toEqual(["t-news", "t-old-sam", "t-sam", "t-stranger"]);
  });

  test("a backfill passes over a thread that never reads, notes it, and still finishes", async () => {
    seedMailbox();
    gateThreads((threadId) => threadId === "t-sam" ? Response.json({ error: { status: "INTERNAL" } }, { status: 500 }) : undefined);
    const { t, as } = await setup();
    await connect(t, as).catch(() => undefined);
    expect((await threads(t)).map((row) => row.gmail!.threadId).sort()).toEqual(["t-news", "t-old-sam", "t-stranger"]);
    expect((await syncState(t)).unreadable).toEqual(["t-sam"]);
  });

  test("a token that runs out on a page's last try gets a new one, and the backfill still finishes", async () => {
    seedMailbox();
    google.pageSize = 25;
    let tries = 0, lapsed = false;
    gateThreads((threadId) => {
      if (threadId === "t-sam") {
        tries++;
        return Response.json({ error: { status: "INTERNAL" } }, { status: 500 });
      }
      if (tries < 4 || lapsed) return undefined;
      lapsed = true;
      return Response.json({ error: { status: "UNAUTHENTICATED" } }, { status: 401 });
    });
    const { t, as } = await setup();
    await connect(t, as).catch(() => undefined);
    expect(lapsed).toBe(true);
    expect((await threads(t)).map((row) => row.gmail!.threadId).sort()).toEqual(["t-news", "t-old-sam", "t-stranger"]);
    expect((await syncState(t)).unreadable).toEqual(["t-sam"]);
  });

  test("a backfill leaves alone the note of a thread the sync failed to read since", async () => {
    const { t, as } = await setup();
    const { _id: accountId } = await connect(t, as);
    google.deliver(inbound("m-first", "t-first", `Sam Lee <${SAM}>`, { internalDate: Date.now() }));
    google.deliver(inbound("m-stuck", "t-stuck", `Sam Lee <${SAM}>`, { internalDate: Date.now() - DAY }));
    let tries = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!/\/threads\/t-stuck\b/.test(String(input))) return await google.fetch(input, init);
      // The last try goes on past a thread it can't read. The sync fails on the first one while it is here.
      if (++tries === 5) await t.mutation(internal.comma.gmailSync.saveUnreadable, { accountId, read: [], failed: [{ threadId: "t-first", error: "500" }] });
      return Response.json({ error: { status: "INTERNAL" } }, { status: 500 });
    });
    await t.action(internal.comma.gmailSync.startBackfill, { accountId, resync: true });
    await settle(t);
    expect(tries).toBeGreaterThanOrEqual(5);
    expect((await syncState(t)).unreadable.sort()).toEqual(["t-first", "t-stuck"]);
  });

  test("chunks more than 25 departed inbox threads across left-inbox steps and skips unreadable ones without looping", async () => {
    const { t, as } = await setup();
    for (let i = 0; i < 30; i++) {
      google.deliver(inbound(`m-dep-${i}`, `t-dep-${i}`, `Sam Lee <${SAM}>`, { internalDate: Date.now() - i * 1000 }));
    }
    await connect(t, as);
    for (let i = 0; i < 30; i++) google.relabel(`t-dep-${i}`, { remove: ["INBOX"] });
    google.forgetBefore = google.historyId + 1;
    google.historyId += 5;
    gateThreads((threadId) => threadId === "t-dep-0" ? Response.json({ error: { status: "INTERNAL" } }, { status: 500 }) : undefined);
    const accountId = (await t.run((ctx) => ctx.db.query("comma_accounts").first()))!._id;
    await t.action(internal.comma.gmailSync.startBackfill, { accountId, resync: true });
    await settle(t);
    const leftInInbox = (await threads(t)).filter((row) => row.gmail?.inInbox);
    expect(leftInInbox.map((row) => row.gmail!.threadId)).toEqual(["t-dep-0"]);
    expect((await syncState(t)).unreadable).toEqual(["t-dep-0"]);
  });

  test("the 5-minute backstop reads what a push missed; the backstop and the watch renewal are registered crons", async () => {
    const { t, as } = await setup();
    await connect(t, as);
    google.deliver(inbound("m11", "t-missed", `Sam Lee <${SAM}>`));
    await t.action(internal.comma.gmailSync.backstop, {});
    expect((await thread(t, "t-missed"))?.lastMessage?.guid).toBe("m11");
    const registered = (crons as unknown as { crons: Record<string, { schedule: unknown }> }).crons;
    expect(registered["comma-gmail-backstop"]?.schedule).toEqual({ type: "interval", minutes: 5 });
    expect(registered["comma-gmail-watch"]?.schedule).toMatchObject({ type: "daily" });
  });

  test("an expired access token refreshes on the next sync", async () => {
    const { t, as } = await setup();
    await connect(t, as);
    const first = google.accessToken;
    vi.advanceTimersByTime(2 * 60 * 60_000);
    google.deliver(inbound("m12", "t-later", `Sam Lee <${SAM}>`));
    await t.action(internal.comma.gmailSync.backstop, {});
    expect(google.accessToken).not.toBe(first);
    expect((await thread(t, "t-later"))?.lastMessage?.guid).toBe("m12");
  });
});

describe("the Mail list", () => {
  test("lists inbox threads newest first, with what People and All inbox filter on, and needs Milad", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    await expect(t.query(api.comma.queries.listEmailThreads, { paginationOpts: { numItems: 10, cursor: null } })).rejects.toThrow("Unauthorized");
    const { page } = await as.query(api.comma.queries.listEmailThreads, { paginationOpts: { numItems: 10, cursor: null } });
    expect(page.map((row) => [row.gmail?.threadId, row.known ?? true, row.gmail?.bulk, row.flags?.unresponded ?? false])).toEqual([
      ["t-news", false, true, true], ["t-stranger", false, false, true], ["t-sam", true, false, true],
    ]);
    expect(page.find((row) => row.gmail?.threadId === "t-sam")).toMatchObject({ displayName: "Sam Lee", gmail: { subject: "Doors" } });
  });
});

describe("attachments", () => {
  const invoice = () => google.deliver(inbound("m-inv", "t-invoice", `Sam Lee <${SAM}>`, {
    subject: "Invoice #42", text: "Invoice attached.",
    html: '<p>Invoice attached.</p><img src="cid:logo@venue" alt="Venue">',
    files: [
      { filename: "invoice-42.pdf", mimeType: "application/pdf", data: "%PDF-1.7 invoice" },
      { filename: "logo.png", mimeType: "image/png", data: "PNGLOGO", contentId: "logo@venue" },
      { filename: "note.txt", mimeType: "text/plain", data: "small", inlineData: true },
    ],
  }));
  const rows = (t: T) => t.run((ctx) => ctx.db.query("comma_attachments").collect());
  const bytes = (t: T, id: Id<"_storage">) => t.run(async (ctx) => await (await ctx.storage.get(id))?.text());

  test("each part becomes an attachment stored from attachments.get, an inline image keeps its cid, and the reader lists them", async () => {
    invoice();
    const { t, as } = await setup();
    await connect(t, as);
    const stored = (await rows(t)).sort((a, b) => a.guid.localeCompare(b.guid));
    expect(stored.map((row) => [row.guid, row.platform, row.filename, row.mimeType, row.totalBytes, row.gmail])).toEqual([
      ["m-inv:1", "gmail", "invoice-42.pdf", "application/pdf", 16, { partId: "1", inline: false }],
      ["m-inv:2", "gmail", "logo.png", "image/png", 7, { partId: "2", inline: true, contentId: "logo@venue" }],
      ["m-inv:3", "gmail", "note.txt", "text/plain", 5, { partId: "3", inline: false }],
    ]);
    expect(await Promise.all(stored.map((row) => bytes(t, row.originalStorageId!)))).toEqual(["%PDF-1.7 invoice", "PNGLOGO", "small"]);
    // Gmail's attachment ids go stale between reads; each download re-read the message and used a fresh one.
    expect(google.gmailCalls("/attachments/").length).toBe(2);

    const [message] = await t.run((ctx) => ctx.db.query("comma_messages").filter((q) => q.eq(q.field("guid"), "m-inv")).collect());
    expect(message!.attachmentGuids).toEqual(["m-inv:1", "m-inv:2", "m-inv:3"]);
    expect(message!.gmail!.html).toContain('data-comma-cid="logo@venue"');
    expect(message!.gmail!.html).not.toContain("cid:");
    const conversationId = (await thread(t, "t-invoice"))!._id;
    const { page } = await as.query(api.comma.queries.listMessages, { conversationId, paginationOpts: { numItems: 10, cursor: null } });
    expect(page[0]!.attachments.map((a) => [a.filename, a.originalUrl !== null])).toEqual([["invoice-42.pdf", true], ["logo.png", true], ["note.txt", true]]);
    expect(await as.query(api.comma.media.attachmentMedia, { guid: "m-inv:1" })).toMatchObject({ guid: "m-inv:1" });

    // Reading the thread again writes nothing twice.
    await t.action(internal.comma.gmailSync.backstop, {});
    google.relabel("t-invoice", { remove: ["UNREAD"] });
    await t.action(internal.comma.gmailSync.backstop, {});
    await settle(t);
    expect((await rows(t)).length).toBe(3);
  });

  test("mail Gmail moves out of Updates gets its whole text and its files", async () => {
    google.deliver(inbound("m-up", "t-up", "Venue <billing@venue.test>", {
      labelIds: ["INBOX", "UNREAD", "CATEGORY_UPDATES"], subject: "Invoice #43", snippet: "Your invoice is", text: "Your invoice is attached, due Friday.", html: "<p>Your invoice is attached, due Friday.</p>",
      files: [{ filename: "invoice-43.pdf", mimeType: "application/pdf", data: "%PDF-1.7 invoice" }],
    }));
    const { t, as } = await setup();
    await connect(t, as);
    const message = async () => (await t.run((ctx) => ctx.db.query("comma_messages").collect())).find((row) => row.guid === "m-up")!;
    expect(await message()).toMatchObject({ text: "Your invoice is", attachmentGuids: [], gmail: { bulk: true } });
    google.relabel("t-up", { remove: ["CATEGORY_UPDATES"], add: ["CATEGORY_PERSONAL"] });
    await t.action(internal.comma.gmailSync.backstop, {});
    await settle(t);
    expect(await message()).toMatchObject({ text: "Your invoice is attached, due Friday.", attachmentGuids: ["m-up:1"], gmail: { bulk: false, html: expect.stringContaining("due Friday") } });
    expect((await thread(t, "t-up"))!.lastMessage).toMatchObject({ text: "Your invoice is attached, due Friday." });
    expect((await rows(t)).map((row) => [row.filename, row.originalStorageId !== undefined])).toEqual([["invoice-43.pdf", true]]);
    // Held in full now, so another label costs one small read.
    const full = fullReads("t-up").length;
    google.relabel("t-up", { add: ["Paid"] });
    await t.action(internal.comma.gmailSync.backstop, {});
    expect(fullReads("t-up").length).toBe(full);
  });

  test("the files backfill gives messages stored before attachments their files, and stops at the end", async () => {
    invoice();
    const { t, as } = await setup();
    await connect(t, as);
    // As a message ingested before this change: no rows, no guids, no blobs.
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("comma_attachments").collect()) {
        // A download still in flight on a slow runner has no blob yet.
        if (row.originalStorageId) await ctx.storage.delete(row.originalStorageId);
        await ctx.db.delete(row._id);
      }
      const message = (await ctx.db.query("comma_messages").collect()).find((row) => row.guid === "m-inv")!;
      await ctx.db.patch(message._id, { attachmentGuids: [] });
    });
    await t.action(internal.comma.gmailSync.startFilesBackfill, {});
    await settle(t);
    const stored = await rows(t);
    expect(stored.map((row) => row.guid).sort()).toEqual(["m-inv:1", "m-inv:2", "m-inv:3"]);
    expect(stored.every((row) => row.originalStorageId !== undefined)).toBe(true);
    const [message] = await t.run((ctx) => ctx.db.query("comma_messages").filter((q) => q.eq(q.field("guid"), "m-inv")).collect());
    expect(message!.attachmentGuids).toHaveLength(3);
  });

  test("a token that runs out partway through a page doesn't stop the files backfill", async () => {
    invoice();
    const { t, as } = await setup();
    await connect(t, as);
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("comma_attachments").collect()) await ctx.db.delete(row._id);
      const message = (await ctx.db.query("comma_messages").collect()).find((row) => row.guid === "m-inv")!;
      await ctx.db.patch(message._id, { attachmentGuids: [] });
    });
    let lapsed = false;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (lapsed || !String(input).includes("/threads/")) return await google.fetch(input, init);
      lapsed = true;
      return Response.json({ error: { status: "UNAUTHENTICATED" } }, { status: 401 });
    });
    await t.action(internal.comma.gmailSync.startFilesBackfill, {});
    await settle(t);
    expect(lapsed).toBe(true);
    expect((await rows(t)).map((row) => row.originalStorageId !== undefined)).toEqual([true, true, true]);
  });

  test("a file that never arrived is fetched on the next full read, and nothing is listed twice", async () => {
    invoice();
    const { t, as } = await setup();
    await connect(t, as);
    const held = (await rows(t)).map((row) => row.guid);
    // As a download that used up its tries: the message lists the file, and no copy of it was kept.
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("comma_attachments").collect()).find((attachment) => attachment.guid === "m-inv:1")!;
      await ctx.storage.delete(row.originalStorageId!);
      await ctx.db.patch(row._id, { originalStorageId: undefined });
    });
    const before = google.gmailCalls("/attachments/").length;
    await t.action(internal.comma.gmailSync.startFilesBackfill, {});
    await settle(t);
    const stored = await rows(t);
    expect(stored.map((row) => row.guid)).toEqual(held);
    expect(await bytes(t, stored.find((row) => row.guid === "m-inv:1")!.originalStorageId!)).toBe("%PDF-1.7 invoice");
    // The files it already holds are not fetched again.
    expect(google.gmailCalls("/attachments/").length - before).toBe(1);
  });

  test("retries transient Gmail attachment download 500s and decodes large base64url payloads accurately", async () => {
    const sample = "A".repeat(128 * 1024) + "hello-world!";
    const encoded = btoa(sample).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(new TextDecoder().decode(decodeGmailAttachment(encoded))).toBe(sample);

    invoice();
    const { t, as } = await setup();
    let failCount = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).includes("/attachments/") && failCount < 2) {
        failCount++;
        return new Response(JSON.stringify({ error: { code: 500, status: "INTERNAL" } }), { status: 500 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    await connect(t, as);
    expect(failCount).toBe(2);
    const stored = await rows(t);
    expect(stored).toHaveLength(3);
    expect(stored.every((row) => row.originalStorageId !== undefined)).toBe(true);
  });

  test("retries Gmail attachment download when OAuth token refresh fails transiently", async () => {
    invoice();
    const { t, as } = await setup();
    await connect(t, as);
    const account = (await t.run((ctx) => ctx.db.query("comma_accounts").collect()))[0]!;
    const attachments = await rows(t);
    // Clear stored files and force an expired access token so downloadFiles hits OAuth refresh.
    await t.run(async (ctx) => {
      for (const row of attachments) await ctx.db.patch(row._id, { originalStorageId: undefined });
    });
    vi.advanceTimersByTime(60 * 60_000);
    let tokenFails = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).includes("oauth2.googleapis.com/token") && tokenFails < 1) {
        tokenFails++;
        return new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    await t.action(internal.comma.gmailFileDownload.downloadFiles, {
      accountId: account._id,
      messageId: "m-inv",
      parts: attachments.map((row) => ({ attachmentId: row._id, partId: row.gmail!.partId, mimeType: row.mimeType! })),
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(tokenFails).toBe(1);
    const restored = await rows(t);
    expect(restored.every((row) => row.originalStorageId !== undefined)).toBe(true);
  });
});

describe("the agent on an email thread", () => {
  test("reads each message's new content, quoted history and markup gone, with the thread's people", async () => {
    seedMailbox();
    const { t, as } = await setup();
    await connect(t, as);
    const conversationId = (await thread(t, "t-sam"))!._id;
    const context = await t.mutation(internal.comma.agentContext.agentContext, { conversationId, limit: 40 });
    expect(context.title).toBe("Sam Lee");
    expect(context.participants).toEqual([expect.objectContaining({ name: "Sam Lee", handles: expect.arrayContaining([SAM]) })]);
    expect(context.messages.map((message) => [message.sender, message.modelText, message.subject, message.threadRef])).toEqual([
      ["Sam Lee", "Yes, 8 works.", "Doors", "t-sam"],
    ]);
    expect(context.messages[0]!.text).toContain("Doors at 8?");
  });
});
