import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import manifest from "../../apps/imsg/slack/manifest.json";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ALLOWED_EMAIL } from "../_lib/authed";
import crons from "../crons";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { expandFlags } from "./conversationView";
import { sealCredentials } from "./credentials";
import { eventCallback, FakeSlack, MILAD, signedEvent, stubSlackEnv, TEAM, TOKEN } from "./fakeSlack.vitest";
import { parseSlackMessage, parseSlackPayload, parseSlackUser, slackRef } from "./slackEvents";
import { isSlackFileUrl } from "./slackFiles";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);
const paginationOpts = { numItems: 50, cursor: null };
const SAM = "U0SAM";
const DANA = "U0DANA";
/** A Slack ts this many minutes ago. */
const ago = (minutes: number) => (Math.floor(Date.now() / 1000) - minutes * 60).toFixed(6);

let slack: FakeSlack;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: Date.now() });
  stubSlackEnv();
  slack = new FakeSlack().install();
  slack.users.set(SAM, { id: SAM, name: "Sam Lee", email: "sam@example.com" });
  slack.users.set(DANA, { id: DANA, name: "Dana" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function connected(slackChannels?: string[]) {
  const t = convexTest(schema, modules);
  const userId = await t.run((ctx) => ctx.db.insert("users", { email: ALLOWED_EMAIL }));
  const credentials = await sealCredentials({ token: TOKEN }, `slack:${TEAM.id}`);
  const accountId = await t.run((ctx) => ctx.db.insert("comma_accounts", {
    platform: "slack", externalId: TEAM.id, label: TEAM.name, selfHandles: [`slack:${MILAD}`], health: "ok", createdAt: 1, credentials,
    ...(slackChannels ? { slackChannels } : {}),
  }));
  return { t, accountId, as: t.withIdentity({ subject: `${userId}|session` }) };
}
type T = Awaited<ReturnType<typeof connected>>["t"];

const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);
const post = async (t: T, payload: object, options?: Parameters<typeof signedEvent>[1]) =>
  await t.fetch("/comma/slack/events", await signedEvent(payload, options));
const messageEvent = <M extends object>(channel: string, channelType: string, message: M) => ({ type: "message", channel, channel_type: channelType, ...message });
const conversations = (t: T) => t.run((ctx) => ctx.db.query("comma_conversations").collect());
/** In message time: events' fetches finish in any order. */
const messages = async (t: T) => (await t.run((ctx) => ctx.db.query("comma_messages").collect())).sort((a, b) => a.dateCreated - b.dateCreated);
const fetched = () => slack.calls.map((call) => call.method);

describe("the Events webhook", () => {
  test("answers Slack's url_verification challenge", async () => {
    const { t } = await connected();
    const response = await post(t, { type: "url_verification", challenge: "abc123", token: "x" });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("abc123");
  });

  test("refuses an unsigned, mis-signed or stale delivery and writes nothing", async () => {
    const { t } = await connected();
    const payload = eventCallback("Ev1", messageEvent("D1", "im", { user: SAM, text: "hi", ts: ago(1) }));
    expect((await t.fetch("/comma/slack/events", { method: "POST", body: JSON.stringify(payload) })).status).toBe(401);
    expect((await post(t, payload, { secret: "wrong" })).status).toBe(401);
    expect((await post(t, payload, { at: Math.floor(Date.now() / 1000) - 6 * 60 })).status).toBe(401);
    await settle(t);
    expect(await t.run((ctx) => ctx.db.query("comma_slack_events").collect())).toEqual([]);
    expect(fetched()).toEqual([]);
  });

  test("a DM lands as a dm conversation named by its person, needing Milad, and a retry of the same event adds nothing", async () => {
    const { t, as } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    const event = eventCallback("Ev1", messageEvent("D1", "im", { user: SAM, text: "lunch? <https://x.test|menu>", ts: ago(1) }));
    expect((await post(t, event)).status).toBe(200);
    expect((await post(t, event)).status).toBe(200);
    await settle(t);
    const [conversation] = await conversations(t);
    expect(conversation).toMatchObject({ platform: "slack", conversationKey: "im:D1", kind: "dm", slack: { channel: "D1" }, participants: [{ address: `slack:${SAM}` }] });
    expect(await messages(t)).toEqual([expect.objectContaining({ guid: `D1:${event.event.ts}`, text: "lunch? menu", modelText: "lunch? menu (https://x.test)", isFromMe: false })]);
    const { page: [row] } = await as.query(api.comma.queries.listConversations, { paginationOpts });
    expect(row?.displayName).toBe("Sam Lee");
    expect(expandFlags(row?.flags)).toMatchObject({ unresponded: true, waiting: false });
    expect(fetched().filter((method) => method === "conversations.info")).toHaveLength(1);
  });

  test("Milad's own message in a DM is from me, and clears the inbound one", async () => {
    const { t, as } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { user: SAM, text: "lunch?", ts: ago(2) })));
    await post(t, eventCallback("Ev2", messageEvent("D1", "im", { user: MILAD, text: "yes", ts: ago(1) })));
    await settle(t);
    expect((await messages(t)).map((message) => [message.text, message.isFromMe])).toEqual([["lunch?", false], ["yes", true]]);
    const { page: [row] } = await as.query(api.comma.queries.listConversations, { paginationOpts });
    expect(expandFlags(row!.flags)).toMatchObject({ unresponded: false, waiting: true });
  });

  test("channel chatter Milad is not in is dropped before any fetch or write", async () => {
    const { t } = await connected();
    slack.channel({ id: "C1", type: "channel", name: "general" });
    for (const [index, text] of ["morning", "anyone seen the van?", "<@U0SAM> yes"].entries()) {
      await post(t, eventCallback(`Ev${index}`, messageEvent("C1", "channel", { user: SAM, text, ts: ago(5 - index) })));
    }
    await post(t, eventCallback("EvReply", messageEvent("C1", "channel", { user: DANA, text: "same", ts: ago(1), thread_ts: ago(5) })));
    await settle(t);
    expect(await conversations(t)).toEqual([]);
    expect(await messages(t)).toEqual([]);
    expect(fetched()).toEqual([]);
  });

  test("a mention starts a thread conversation with the whole thread, and later replies in it land there", async () => {
    const { t, as } = await connected();
    const root = ago(10);
    slack.channel({ id: "C1", type: "channel", name: "bookings", messages: [
      { ts: root, user: SAM, text: "load-in time?", reply_count: 2 },
      { ts: ago(9), user: DANA, text: "6pm I think", thread_ts: root },
      { ts: ago(8), user: SAM, text: "<@U066UCP4FS6> can you confirm?", thread_ts: root },
    ] });
    await post(t, eventCallback("Ev1", messageEvent("C1", "channel", slack.channels.get("C1")!.messages[2]!)));
    await settle(t);
    const [thread] = await conversations(t);
    expect(thread).toMatchObject({ conversationKey: `th:C1:${root}`, kind: "thread", rawDisplayName: "#bookings", slack: { channel: "C1", threadTs: root, following: true } });
    expect((await messages(t)).map((message) => [message.text, message.mentionsMe])).toEqual([
      ["load-in time?", false], ["6pm I think", false], ["@Milad can you confirm?", true],
    ]);
    await post(t, eventCallback("Ev2", messageEvent("C1", "channel", { user: DANA, text: "it's 6", ts: ago(1), thread_ts: root })));
    await settle(t);
    expect((await messages(t)).reverse()[0]).toMatchObject({ text: "it's 6", conversationId: thread!._id, threadRef: root });
    const { page: [row] } = await as.query(api.comma.queries.listConversations, { paginationOpts });
    expect(row).toMatchObject({ displayName: "#bookings", flags: { unresponded: true } });
  });

  test("a busy opted-in channel never needs Milad until someone mentions him", async () => {
    const { t, as } = await connected(["C2"]);
    slack.channel({ id: "C2", type: "channel", name: "ops" });
    for (let index = 0; index < 4; index++) {
      await post(t, eventCallback(`Ev${index}`, messageEvent("C2", "channel", { user: index % 2 ? SAM : DANA, text: `update ${index}`, ts: ago(10 - index) })));
    }
    await settle(t);
    const list = async () => (await as.query(api.comma.queries.listConversations, { paginationOpts })).page;
    const initial = await list();
    expect(initial).toEqual([expect.objectContaining({ kind: "channel", displayName: "#ops", participants: [] })]);
    expect(expandFlags(initial[0]!.flags)).toMatchObject({ unresponded: false, waiting: false });
    await post(t, eventCallback("EvMention", messageEvent("C2", "channel", { user: SAM, text: "<@U066UCP4FS6> sign off?", ts: ago(1) })));
    await settle(t);
    expect(expandFlags((await list())[0]!.flags)).toMatchObject({ unresponded: true });
    await post(t, eventCallback("EvMine", messageEvent("C2", "channel", { user: MILAD, text: "done", ts: ago(0) })));
    await settle(t);
    expect(expandFlags((await list())[0]!.flags)).toMatchObject({ unresponded: false, waiting: false });
  });

  test("an edit replaces the text and a delete retracts the message", async () => {
    const { t } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    const ts = ago(3);
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { user: SAM, text: "see you at 5", ts })));
    await post(t, eventCallback("Ev2", { type: "message", subtype: "message_changed", channel: "D1", channel_type: "im",
      message: { user: SAM, text: "see you at 6", ts, edited: { ts: ago(2) } } }));
    await settle(t);
    expect((await messages(t))[0]).toMatchObject({ text: "see you at 6", edited: true });
    await post(t, eventCallback("Ev3", { type: "message", subtype: "message_deleted", channel: "D1", channel_type: "im", deleted_ts: ts }));
    await settle(t);
    expect((await messages(t))[0]).toMatchObject({ retracted: true, text: "" });
  });

  test("deleting a thread root via message_changed tombstone retracts the message", async () => {
    const { t } = await connected();
    const ts = ago(5);
    await post(t, eventCallback("EvRoot1", { type: "message", channel: "D1", channel_type: "im", user: SAM, text: "root with replies", ts }));
    await settle(t);
    expect((await messages(t))[0]).toMatchObject({ text: "root with replies", retracted: false });
    await post(t, eventCallback("EvRootTomb", {
      type: "message", subtype: "message_changed", channel: "D1", channel_type: "im",
      message: { type: "message", subtype: "tombstone", text: "This message was deleted.", ts, thread_ts: ts },
    }));
    await settle(t);
    expect((await messages(t))[0]).toMatchObject({ retracted: true, text: "" });
  });

  test("bot messages and joins are not kept", async () => {
    const { t } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { subtype: "bot_message", bot_id: "B1", text: "reminder", ts: ago(2) })));
    await post(t, eventCallback("Ev2", messageEvent("D1", "im", { subtype: "channel_join", user: SAM, text: "joined", ts: ago(1) })));
    await settle(t);
    expect(await messages(t)).toEqual([]);
  });

  test("a new DM whose first read is rate limited is read again, and its message lands", async () => {
    const { t } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    slack.rateLimitOnce.set("conversations.info", 1);
    const event = eventCallback("Ev1", messageEvent("D1", "im", { user: SAM, text: "lunch?", ts: ago(1) }));
    expect((await post(t, event)).status).toBe(200);
    await settle(t);
    expect(await conversations(t)).toEqual([expect.objectContaining({ conversationKey: "im:D1", participants: [{ address: `slack:${SAM}`, name: null }] })]);
    expect((await messages(t)).map((message) => message.text)).toEqual(["lunch?"]);
    expect(fetched().filter((method) => method === "conversations.info")).toHaveLength(2);
  });

  test("when a new thread can never be read, the reply the event carried is still kept", async () => {
    const { t } = await connected();
    const root = ago(10);
    slack.channel({ id: "C1", type: "channel", name: "bookings", messages: [{ ts: root, user: SAM, text: "load-in time?", reply_count: 1 }] });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/conversations.replies")) return new Response("upstream", { status: 503 });
      return await slack.fetch(input, init);
    });
    await post(t, eventCallback("Ev1", messageEvent("C1", "channel", { user: SAM, text: "<@U066UCP4FS6> can you confirm?", ts: ago(1), thread_ts: root })));
    await settle(t);
    expect((await messages(t)).map((message) => [message.text, message.mentionsMe])).toEqual([["@Milad can you confirm?", true]]);
    expect(await conversations(t)).toEqual([expect.objectContaining({ conversationKey: `th:C1:${root}`, slack: { channel: "C1", threadTs: root, following: true, inChannel: true } })]);
  });
});

describe("threads", () => {
  /** Slack holds the message, then delivers its event. */
  let event = 0;
  async function say(t: T, channel: string, type: string, message: { ts: string; user: string; text: string; thread_ts?: string }) {
    slack.channels.get(channel)!.messages.push(message);
    await post(t, eventCallback(`EvSay${event++}`, messageEvent(channel, type, message)));
    await settle(t);
  }
  const byKey = async (t: T, key: string) => (await conversations(t)).find((conversation) => conversation.conversationKey === key);
  const list = async (as: Awaited<ReturnType<typeof connected>>["as"]) =>
    (await as.query(api.comma.queries.listConversations, { paginationOpts })).page;
  const thread = async (as: Awaited<ReturnType<typeof connected>>["as"], conversationId: Id<"comma_conversations">) =>
    (await as.query(api.comma.queries.listMessages, { conversationId, paginationOpts })).page;

  test("in an opted-in channel a thread Milad isn't in is kept beside it, wanting nothing, until he is mentioned in it", async () => {
    const { t, as } = await connected(["C2"]);
    slack.channel({ id: "C2", type: "channel", name: "ops" });
    const root = ago(10);
    await say(t, "C2", "channel", { ts: root, user: SAM, text: "van's here" });
    await say(t, "C2", "channel", { ts: ago(9), user: DANA, text: "unloading", thread_ts: root });
    const channel = (await byKey(t, "ch:C2"))!;
    const reply = (await byKey(t, `th:C2:${root}`))!;
    expect(reply).toMatchObject({ kind: "thread", rawDisplayName: "#ops", slack: { channel: "C2", threadTs: root, following: false }, unlisted: true });
    expect((await messages(t)).map((message) => [message.text, message.conversationId === channel._id, message.replyCount])).toEqual([
      ["van's here", true, 1], ["unloading", false, undefined],
    ]);
    expect((await list(as)).map((row) => row._id)).toEqual([channel._id]);
    expect((await thread(as, channel._id)).map((message) => [message.text, message.thread])).toEqual([
      ["van's here", { conversationId: reply._id, replyCount: 1 }],
    ]);
    expect((await thread(as, reply._id)).map((message) => [message.text, message.thread])).toEqual([["unloading", undefined], ["van's here", undefined]]);

    await say(t, "C2", "channel", { ts: ago(8), user: SAM, text: `<@${MILAD}> can you sign?`, thread_ts: root });
    expect(await list(as)).toEqual([
      expect.objectContaining({ _id: reply._id, kind: "thread", flags: expect.objectContaining({ unresponded: true }), thread: { parentId: channel._id, replyCount: 2 } }),
      expect.objectContaining({ _id: channel._id }),
    ]);
    expect((await byKey(t, `th:C2:${root}`))!.unlisted).toBeUndefined();
    await say(t, "C2", "channel", { ts: ago(7), user: MILAD, text: "signed", thread_ts: root });
    expect((await list(as)).map((row) => row._id)).toEqual([channel._id]);
    expect((await messages(t)).find((message) => message.text === "van's here")!.replyCount).toBe(3);
  });

  describe("a thread in a channel is owed for its unanswered mention of Milad, not for whoever wrote last", () => {
    const flags = async (as: Awaited<ReturnType<typeof connected>>["as"], conversationId: Id<"comma_conversations">) =>
      expandFlags((await as.query(api.comma.queries.getConversation, { conversationId }))!.flags);
    const opsThread = async (rootText: string, rootUser = SAM) => {
      const context = await connected(["C2"]);
      slack.channel({ id: "C2", type: "channel", name: "ops" });
      const root = ago(20);
      await say(context.t, "C2", "channel", { ts: root, user: rootUser, text: rootText });
      return { ...context, root, reply: (text: string, user: string, minutes: number) => say(context.t, "C2", "channel", { ts: ago(minutes), user, text, thread_ts: root }) };
    };

    test("a mention with no reply from Milad stays owed through other people's replies", async () => {
      const { t, as, root, reply } = await opsThread("site visit Saturday");
      await reply(`<@${MILAD}> is it still on?`, SAM, 19);
      await reply("I think so", DANA, 18);
      await reply("Dana, can you check the van too?", SAM, 17);
      const conversation = (await byKey(t, `th:C2:${root}`))!;
      expect(conversation.slack).toMatchObject({ following: true, inChannel: true });
      expect(await flags(as, conversation._id)).toMatchObject({ unresponded: true, waiting: false });
    });

    test("an acknowledgement after Milad's reply doesn't reopen it, and a new mention does", async () => {
      const { t, as, root, reply } = await opsThread("van's here");
      await reply(`<@${MILAD}> can you sign?`, SAM, 19);
      await reply("signed", MILAD, 18);
      await reply("thanks!", SAM, 17);
      const conversation = (await byKey(t, `th:C2:${root}`))!;
      expect(await flags(as, conversation._id)).toMatchObject({ unresponded: false, waiting: false });
      expect((await list(as)).map((row) => row.displayName)).toEqual(["#ops"]);
      await reply(`<@${MILAD}> one more form`, DANA, 16);
      expect(await flags(as, conversation._id)).toMatchObject({ unresponded: true });
    });

    test("teammates answering each other in Milad's thread owe him nothing", async () => {
      const { t, as, root, reply } = await opsThread("who has the van keys?", MILAD);
      await reply("I do", SAM, 19);
      await reply("cool, bring them at 6", DANA, 18);
      expect(await flags(as, (await byKey(t, `th:C2:${root}`))!._id)).toMatchObject({ unresponded: false, waiting: false });
    });

    test("a settle dismisses the mention, so later replies keep it settled until an unsettle", async () => {
      const { t, as, root, reply } = await opsThread("load-in?");
      await reply(`<@${MILAD}> load-in time?`, SAM, 19);
      const { _id } = (await byKey(t, `th:C2:${root}`))!;
      await as.mutation(api.comma.triage.settle, { conversationId: _id });
      await reply("never mind, found it", SAM, 18);
      expect(await flags(as, _id)).toMatchObject({ unresponded: false });
      await as.mutation(api.comma.triage.unsettle, { conversationId: _id });
      expect(await flags(as, _id)).toMatchObject({ unresponded: true });
    });

    test("a thread settled before the rule stays settled once the backfill finds its mention", async () => {
      const { t, as, root, reply } = await opsThread("van's here");
      await reply(`<@${MILAD}> can you sign?`, SAM, 19);
      await reply("thanks all", DANA, 18);
      const { _id, slack: thread } = (await byKey(t, `th:C2:${root}`))!;
      await t.run(async (ctx) => {
        await ctx.db.patch(_id, { slack: { ...thread!, inChannel: undefined } });
        const state = await ctx.db.query("comma_conversation_state").withIndex("by_conversationId", (q) => q.eq("conversationId", _id)).unique();
        await ctx.db.patch(state!._id, { mentionAnchor: undefined });
      });
      await as.mutation(api.comma.triage.settle, { conversationId: _id });
      expect(await t.mutation(internal.comma.migrations.backfillMentionAnchorsPage, { cursor: null, limit: 100, dryRun: false }))
        .toMatchObject({ changed: 1, anchored: 0 });
      expect(await flags(as, _id)).toMatchObject({ unresponded: false });
      await reply("one more thing", SAM, 17);
      expect(await flags(as, _id), "later chatter").toMatchObject({ unresponded: false });
      await reply(`<@${MILAD}> and this?`, SAM, 16);
      expect(await flags(as, _id), "a new mention").toMatchObject({ unresponded: true });
    });

    test("the backfill stamps a followed thread from before the rule and finds the mention in its root", async () => {
      const { t, as, root, reply } = await opsThread(`<@${MILAD}> is the site visit still on?`);
      await reply("probably", DANA, 19);
      const { _id, slack: thread } = (await byKey(t, `th:C2:${root}`))!;
      // As #uw-26-directors is stored: followed, its mention in the root, which lives in the channel.
      await t.run((ctx) => ctx.db.patch(_id, { slack: { ...thread!, following: true, inChannel: undefined }, unlisted: undefined }));
      const run = (dryRun: boolean) => t.mutation(internal.comma.migrations.backfillMentionAnchorsPage, { cursor: null, limit: 100, dryRun });
      expect(await run(true)).toMatchObject({ changed: 1, anchored: 1 });
      expect((await byKey(t, `th:C2:${root}`))!.slack?.inChannel).toBeUndefined();
      expect(await run(false)).toMatchObject({ changed: 1, anchored: 1 });
      expect(await run(false)).toMatchObject({ changed: 0, anchored: 1 });
      expect(await flags(as, _id)).toMatchObject({ unresponded: true });
    });
  });

  test("a reply in a DM is its own followed thread beside the DM, listed while it needs Milad", async () => {
    const { t, as } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    const root = ago(10);
    await say(t, "D1", "im", { ts: root, user: MILAD, text: "set times?" });
    await say(t, "D1", "im", { ts: ago(9), user: SAM, text: "9 to 11", thread_ts: root });
    const dm = (await byKey(t, "im:D1"))!;
    const reply = (await byKey(t, `th:D1:${root}`))!;
    expect(reply).toMatchObject({ kind: "thread", slack: { following: true, inChannel: false }, participants: [{ address: `slack:${SAM}` }] });
    expect((await messages(t)).map((message) => [message.text, message.conversationId === dm._id])).toEqual([["set times?", true], ["9 to 11", false]]);
    const [first, second] = await list(as);
    expect(first).toMatchObject({ _id: reply._id, displayName: "Sam Lee", flags: { unresponded: true }, thread: { parentId: dm._id, replyCount: 1 } });
    expect(second).toMatchObject({ _id: dm._id, flags: { waiting: true } });
  });

  test("someone's reaction shows on the message and leaves with its removal; Milad's own is the one he sent", async () => {
    const { t, as } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    const ts = ago(5);
    await say(t, "D1", "im", { ts, user: SAM, text: "done" });
    const react = (id: string, type: "reaction_added" | "reaction_removed", user: string, reaction: string, minutes: number) => post(t, eventCallback(id, {
      type, user, reaction, item: { type: "message", channel: "D1", ts }, item_user: SAM, event_ts: ago(minutes),
    }));
    await react("EvR1", "reaction_added", SAM, "tada", 4);
    await react("EvR2", "reaction_added", DANA, "partyparrot", 4);
    await react("EvR3", "reaction_added", MILAD, "heart", 3);
    await react("EvR4", "reaction_added", SAM, "+1::skin-tone-3", 3);
    await react("EvR5", "reaction_removed", SAM, "tada", 2);
    await react("EvR6", "reaction_added", SAM, "eyes", 1).then(() => post(t, eventCallback("EvR7", {
      type: "reaction_added", user: SAM, reaction: "eyes", item: { type: "message", channel: "D1", ts: "1.000000" }, event_ts: ago(1),
    })));
    const [dm] = await conversations(t);
    const [message] = await thread(as, dm!._id);
    expect(message!.reactions.map((reaction) => [reaction.key, reaction.isFromMe, reaction.senderAddress]).sort()).toEqual([
      ["emoji::partyparrot:", false, `slack:${DANA}`], ["emoji:❤️", true, null], ["emoji:👀", false, `slack:${SAM}`], ["emoji:👍", false, `slack:${SAM}`],
    ]);
    expect(await t.run((ctx) => ctx.db.query("comma_reactions").collect())).toHaveLength(5);
  });
});

describe("the Slack app manifest", () => {
  test("every event it subscribes to is one the webhook reads", () => {
    const samples: Record<string, object> = {
      "message.channels": messageEvent("C1", "channel", { user: SAM, text: "hi", ts: "1.0" }),
      "message.groups": messageEvent("G1", "group", { user: SAM, text: "hi", ts: "1.0" }),
      "message.im": messageEvent("D1", "im", { user: SAM, text: "hi", ts: "1.0" }),
      "message.mpim": messageEvent("G2", "mpim", { user: SAM, text: "hi", ts: "1.0" }),
      reaction_added: { type: "reaction_added", user: SAM, reaction: "tada", item: { type: "message", channel: "D1", ts: "1.0" }, event_ts: "2.0" },
      reaction_removed: { type: "reaction_removed", user: SAM, reaction: "tada", item: { type: "message", channel: "D1", ts: "1.0" }, event_ts: "2.0" },
      user_change: { type: "user_change", user: { id: SAM, profile: { display_name: "Sam" } } },
    };
    expect([...manifest.settings.event_subscriptions.user_events].sort()).toEqual(Object.keys(samples).sort());
    for (const [name, sample] of Object.entries(samples)) {
      expect(parseSlackPayload(eventCallback(name, sample)), name).toMatchObject({ type: "event", event: expect.objectContaining({ kind: expect.any(String) }) });
    }
  });
});

describe("people from Slack users", () => {
  test("a user whose email is a person's joins that person; anyone else gets a person named from Slack", async () => {
    const { t } = await connected();
    const samPerson = await t.run(async (ctx) => {
      const person_id = await ctx.db.insert("people", { display_name: "Samantha Lee", normalized_phones: ["+15550001111"], normalized_emails: ["sam@example.com"],
        identity_count: 1, message_count: 0, is_self: false, auto_clustered: false, created_at: "x", updated_at: "x" });
      await ctx.db.insert("identities", { person_id, kind: "email", value: "sam@example.com", normalized: "sam@example.com", source: "apple_contact",
        is_self: false, message_count: 0, chat_count: 0, created_at: "x", updated_at: "x", display_name: "Samantha Lee" });
      await ctx.db.insert("identities", { person_id, kind: "phone", value: "+15550001111", normalized: "+15550001111", source: "apple_contact",
        is_self: false, message_count: 0, chat_count: 0, created_at: "x", updated_at: "x" });
      return person_id;
    });
    slack.channel({ id: "G1", type: "mpim", members: [MILAD, SAM, DANA] });
    await post(t, eventCallback("Ev1", messageEvent("G1", "mpim", { user: DANA, text: "hey both", ts: ago(1) })));
    await settle(t);
    const identities = await t.run((ctx) => ctx.db.query("identities").withIndex("by_kind_normalized", (q) => q.eq("kind", "slack")).collect());
    const byUser = Object.fromEntries(identities.map((identity) => [identity.value, identity]));
    expect(byUser[`slack:${SAM}`]?.person_id).toBe(samPerson);
    const dana = await t.run((ctx) => ctx.db.get(byUser[`slack:${DANA}`]!.person_id!));
    expect(dana).toMatchObject({ display_name: "Dana", auto_clustered: true, normalized_phones: [] });
    expect(await t.run((ctx) => ctx.db.get(samPerson))).toMatchObject({ display_name: "Samantha Lee", normalized_phones: ["+15550001111"] });
    const [group] = await conversations(t);
    expect(group).toMatchObject({ kind: "group", rawDisplayName: "", participants: [{ address: `slack:${SAM}` }, { address: `slack:${DANA}` }] });
  });

  test("a profile change renames the user's identity", async () => {
    const { t } = await connected();
    slack.channel({ id: "D1", type: "im", user: DANA });
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { user: DANA, text: "hi", ts: ago(1) })));
    await post(t, eventCallback("Ev2", { type: "user_change", user: { id: DANA, name: "dana", profile: { display_name: "Dana K" } } }));
    await settle(t);
    const identity = await t.run((ctx) => ctx.db.query("identities").withIndex("by_kind_normalized", (q) => q.eq("kind", "slack").eq("normalized", `slack:${DANA}`)).first());
    expect(await t.run((ctx) => ctx.db.get(identity!.person_id!))).toMatchObject({ display_name: "Dana K" });
  });
});

describe("Slack profile pictures", () => {
  const DANA_PHOTO = "https://avatars.slack-edge.com/2026-01-01/dana_192.jpg";
  const slackPerson = async (t: T, userId: string) => {
    const identity = await t.run((ctx) => ctx.db.query("identities").withIndex("by_kind_normalized", (q) => q.eq("kind", "slack").eq("normalized", `slack:${userId}`)).first());
    return await t.run((ctx) => ctx.db.get(identity!.person_id!));
  };
  const participantPhotos = async (as: Awaited<ReturnType<typeof connected>>["as"]) => Object.fromEntries(
    (await as.query(api.comma.queries.listConversations, { paginationOpts })).page.flatMap((row) => row.participants.map((p) => [p.address, p.photoUrl ?? null])));

  test("a picture the user set parses at 192px, falling back to 72px; Slack's generated default parses as none", () => {
    const user = (profile: object) => parseSlackUser({ id: DANA, profile: { display_name: "Dana", ...profile } });
    expect(user({ is_custom_image: true, image_72: "https://x/72.jpg", image_192: "https://x/192.jpg" })?.image).toBe("https://x/192.jpg");
    expect(user({ is_custom_image: true, image_72: "https://x/72.jpg" })?.image).toBe("https://x/72.jpg");
    expect(user({ is_custom_image: false, image_192: "https://secure.gravatar.com/avatar/0.jpg" })).toEqual({ id: DANA, name: "Dana" });
    expect(user({ image_192: "https://secure.gravatar.com/avatar/0.jpg" })).toEqual({ id: DANA, name: "Dana" });
  });

  test("a Slack-only person shows their Slack picture; a matched contact's own photo wins over it; no picture is initials", async () => {
    slack.users.set(SAM, { id: SAM, name: "Sam Lee", email: "sam@example.com", image: "https://avatars.slack-edge.com/sam_192.jpg" });
    slack.users.set(DANA, { id: DANA, name: "Dana", image: DANA_PHOTO });
    slack.users.set("U0BO", { id: "U0BO", name: "Bo" });
    const { t, as } = await connected();
    const contactPhoto = await t.run(async (ctx) => {
      const photoStorageId = await ctx.storage.store(new Blob(["jpg"], { type: "image/jpeg" }));
      const person_id = await ctx.db.insert("people", { display_name: "Samantha Lee", normalized_phones: [], normalized_emails: ["sam@example.com"],
        identity_count: 1, message_count: 0, is_self: false, auto_clustered: false, created_at: "x", updated_at: "x", photoStorageId, photoHash: "a".repeat(64) });
      await ctx.db.insert("identities", { person_id, kind: "email", value: "sam@example.com", normalized: "sam@example.com", source: "apple_contact",
        is_self: false, message_count: 0, chat_count: 0, created_at: "x", updated_at: "x" });
      return await ctx.storage.getUrl(photoStorageId);
    });
    slack.channel({ id: "G1", type: "mpim", members: [MILAD, SAM, DANA, "U0BO"] });
    await post(t, eventCallback("Ev1", messageEvent("G1", "mpim", { user: DANA, text: "hey all", ts: ago(1) })));
    await settle(t);
    expect(await participantPhotos(as)).toEqual({ [`slack:${SAM}`]: contactPhoto, [`slack:${DANA}`]: DANA_PHOTO, "slack:U0BO": null });
    expect(await slackPerson(t, SAM)).toMatchObject({ avatar_url: "https://avatars.slack-edge.com/sam_192.jpg" });
  });

  test("a profile change with a new picture replaces the old one, and going back to the default clears it", async () => {
    slack.users.set(DANA, { id: DANA, name: "Dana", image: DANA_PHOTO });
    const { t, as } = await connected();
    slack.channel({ id: "D1", type: "im", user: DANA });
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { user: DANA, text: "hi", ts: ago(1) })));
    await settle(t);
    expect(await participantPhotos(as)).toEqual({ [`slack:${DANA}`]: DANA_PHOTO });
    const changed = (profile: object) => ({ type: "user_change", user: { id: DANA, name: "dana", profile: { display_name: "Dana", ...profile } } });
    await post(t, eventCallback("Ev2", changed({ is_custom_image: true, image_192: "https://avatars.slack-edge.com/dana_new_192.jpg" })));
    expect(await participantPhotos(as)).toEqual({ [`slack:${DANA}`]: "https://avatars.slack-edge.com/dana_new_192.jpg" });
    await post(t, eventCallback("Ev3", changed({ is_custom_image: false, image_192: "https://secure.gravatar.com/avatar/0.jpg" })));
    expect(await participantPhotos(as)).toEqual({ [`slack:${DANA}`]: null });
    expect(await slackPerson(t, DANA)).not.toHaveProperty("avatar_url");
  });

  test("refreshUsers fills pictures for users already in the graph by re-reading users.list alone, page by page", async () => {
    const { t, accountId } = await connected();
    slack.channel({ id: "D1", type: "im", user: DANA });
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { user: DANA, text: "hi", ts: ago(1) })));
    await settle(t);
    expect(await slackPerson(t, DANA)).not.toHaveProperty("avatar_url");
    slack.users.set(DANA, { id: DANA, name: "Dana", image: DANA_PHOTO });
    slack.pageSize = 1;
    slack.rateLimitOnce.set("users.list", 2);
    slack.calls.length = 0;
    expect(await t.mutation(internal.comma.slackSync.refreshUsers, {})).toBe(1);
    await settle(t);
    expect(await slackPerson(t, DANA)).toMatchObject({ avatar_url: DANA_PHOTO });
    expect(new Set(fetched())).toEqual(new Set(["users.list"]));
    expect(fetched()).toHaveLength(slack.users.size + 1);
    const row = await t.run((ctx) => ctx.db.query("comma_sync_state").withIndex("by_account_key", (q) => q.eq("accountId", accountId).eq("key", "slack:backfill:users")).unique());
    expect(JSON.parse(row!.cursor!)).toMatchObject({ step: "done" });
  });
});

describe("backfill", () => {
  function workspace() {
    slack.pageSize = 2;
    const threadRoot = ago(600);
    slack.channel({ id: "D1", type: "im", user: SAM, messages: [
      { ts: ago(60 * 24 * 120), user: SAM, text: "too old" },
      ...[5, 4, 3, 2, 1].map((hours) => ({ ts: ago(hours * 60), user: hours % 2 ? SAM : MILAD, text: `dm ${hours}` })),
    ] });
    slack.channel({ id: "G1", type: "mpim", members: [MILAD, SAM, DANA], messages: [{ ts: ago(90), user: DANA, text: "group hello" }] });
    slack.channel({ id: "C9", type: "channel", name: "random", messages: [
      { ts: threadRoot, user: DANA, text: "who has the keys?", reply_count: 2 },
      { ts: ago(590), user: MILAD, text: "I do", thread_ts: threadRoot },
      { ts: ago(580), user: DANA, text: "thanks", thread_ts: threadRoot },
      { ts: ago(30), user: SAM, text: "unrelated chatter" },
    ] });
  }

  async function connectThroughOAuth(t: T, as: Awaited<ReturnType<typeof connected>>["as"]) {
    const install = new URL(await as.action(api.comma.slackAuth.startSlackConnect, {}));
    await t.fetch(`/comma/oauth/slack/callback?code=good-code&state=${install.searchParams.get("state")}`, { method: "GET" });
    await settle(t);
  }

  test("reads 90 days of DMs and group DMs, and the threads Milad is in, across pages", async () => {
    workspace();
    const t = convexTest(schema, modules);
    const userId = await t.run((ctx) => ctx.db.insert("users", { email: ALLOWED_EMAIL }));
    const as = t.withIdentity({ subject: `${userId}|session` });
    await connectThroughOAuth(t, as);
    const keys = (await conversations(t)).map((conversation) => conversation.conversationKey).sort();
    expect(keys).toEqual(["im:D1", "mpim:G1", `th:C9:${slack.channels.get("C9")!.messages[0]!.ts}`]);
    const texts = (await messages(t)).map((message) => message.text).sort();
    expect(texts).toEqual(["I do", "dm 1", "dm 2", "dm 3", "dm 4", "dm 5", "group hello", "thanks", "who has the keys?"]);
    const [state] = await t.run((ctx) => ctx.db.query("comma_sync_state").collect());
    expect(JSON.parse(state!.cursor!)).toMatchObject({ step: "done" });
  });

  test("a second run writes nothing new, and a rate limit waits and carries on", async () => {
    workspace();
    const t = convexTest(schema, modules);
    const userId = await t.run((ctx) => ctx.db.insert("users", { email: ALLOWED_EMAIL }));
    const as = t.withIdentity({ subject: `${userId}|session` });
    slack.rateLimitOnce.set("conversations.history", 2);
    await connectThroughOAuth(t, as);
    const first = { conversations: (await conversations(t)).length, messages: await messages(t) };
    expect(first.messages).toHaveLength(9);
    const [{ _id: accountId }] = await as.query(api.comma.accounts.listAccounts, {});
    await t.mutation(internal.comma.slackSync.startBackfill, { accountId });
    await settle(t);
    expect((await conversations(t)).length).toBe(first.conversations);
    expect(await messages(t)).toEqual(first.messages);
  });

  test("an opted-in channel's top-level messages are read too", async () => {
    workspace();
    const { t, accountId } = await connected(["C9"]);
    await t.mutation(internal.comma.slackSync.startBackfill, { accountId });
    await settle(t);
    const channel = (await conversations(t)).find((conversation) => conversation.conversationKey === "ch:C9");
    expect(channel).toMatchObject({ kind: "channel", rawDisplayName: "#random" });
    expect((await messages(t)).filter((message) => message.conversationId === channel!._id).map((message) => message.text).sort())
      .toEqual(["unrelated chatter", "who has the keys?"]);
  });
});

describe("files", () => {
  const attachments = (t: T) => t.run((ctx) => ctx.db.query("comma_attachments").collect());
  const listed = async (as: Awaited<ReturnType<typeof connected>>["as"], conversationId: Id<"comma_conversations">) =>
    (await as.query(api.comma.queries.listMessages, { conversationId, paginationOpts })).page;

  test("only Slack's own file hosts are ones the token may be sent to", () => {
    expect(["https://files.slack.com/files-pri/T1-F1/a.png", "https://files.slack.com/files-tmb/T1-F1/a_720.png", "https://acme.enterprise.slack.com/files/a.png"].map(isSlackFileUrl))
      .toEqual([true, true, true]);
    expect(["https://drive.example.test/deck", "http://files.slack.com/files-pri/T1-F1/a.png", "https://files.slack.com.example.test/a.png",
      "https://notslack.com/a.png", "not a url"].map(isSlackFileUrl)).toEqual([false, false, false, false, false]);
  });

  test("a file hosted outside Slack is never asked for, so the token never leaves Slack, and it stays a tile", async () => {
    const { t, as } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      asked.push(String(input));
      return await slack.fetch(input, init);
    });
    const files = [{ id: "F1", name: "deck.pdf", mimetype: "application/pdf", size: 10, mode: "external", url_private: "https://drive.example.test/deck",
      thumb_720: "https://drive.example.test/deck-thumb" }];
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { subtype: "file_share", user: SAM, text: "the deck", ts: ago(1), files })));
    await settle(t);
    expect(asked.filter((url) => url.includes("drive.example.test"))).toEqual([]);
    const [message] = await messages(t);
    const [row] = await listed(as, message!.conversationId);
    expect(row!.attachments.map((a) => [a.filename, a.originalUrl, a.thumbUrl])).toEqual([["deck.pdf", null, null]]);
    expect(await t.run((ctx) => ctx.db.system.query("_storage").collect())).toEqual([]);
  });

  test("a file waits out a rate limit however long it lasts, and still lands", async () => {
    const { t, as } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    const ts = ago(1);
    const flyer = slack.file("F1", "flyer.png", "image/png", 2048);
    let refused = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === flyer.url_private && refused < 15) {
        refused++;
        return new Response(null, { status: 429, headers: { "Retry-After": "30" } });
      }
      return await slack.fetch(input, init);
    });
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { subtype: "file_share", user: SAM, text: "", ts, files: [flyer] })));
    await settle(t);
    expect(refused).toBe(15);
    expect(await as.query(api.comma.media.attachmentMedia, { guid: `D1:${ts}:F1` })).toMatchObject({ originalUrl: expect.any(String) });
  });

  test("an image lands inline from storage, read with the token, and the lightbox finds it by its guid", async () => {
    const { t, as } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    const ts = ago(1);
    const flyer = slack.file("F1", "flyer.png", "image/png", 2048, { original_w: 1080, original_h: 1350, thumb_720: "https://files.slack.com/thumb/F1" });
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { subtype: "file_share", user: SAM, text: "", ts, files: [flyer] })));
    await settle(t);
    const [message] = await messages(t);
    const guid = `D1:${ts}:F1`;
    expect(message).toMatchObject({ attachmentGuids: [guid] });
    const [row] = await listed(as, message!.conversationId);
    expect(row!.attachments).toEqual([expect.objectContaining({
      guid, platform: "slack", filename: "flyer.png", mimeType: "image/png", width: 1080, height: 1350, totalBytes: 2048,
      originalUrl: expect.any(String), thumbUrl: null,
    })]);
    expect(slack.calls.filter((call) => call.method === "files")).toEqual([{ method: "files", params: { url: flyer.url_private }, token: TOKEN }]);
    expect(await as.query(api.comma.media.attachmentMedia, { guid })).toMatchObject({ originalUrl: expect.any(String) });
  });

  test("a large image also stores Slack's thumbnail, and one over the cap keeps only the thumbnail", async () => {
    const { t, as } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    const thumb = (id: string) => {
      slack.files.set(`https://files.slack.com/thumb/${id}`, { bytes: new Uint8Array(64), type: "image/jpeg" });
      return { thumb_720: `https://files.slack.com/thumb/${id}` };
    };
    const big = slack.file("F1", "big.jpg", "image/jpeg", 2 * 1024 * 1024, thumb("F1"));
    const huge = { ...slack.file("F2", "huge.jpg", "image/jpeg", 64), size: 30 * 1024 * 1024, ...thumb("F2") };
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { subtype: "file_share", user: SAM, text: "", ts: ago(1), files: [big, huge] })));
    await settle(t);
    const [message] = await messages(t);
    const [row] = await listed(as, message!.conversationId);
    expect(row!.attachments.map((a) => [a.filename, a.originalUrl !== null, a.thumbUrl !== null]).sort()).toEqual([["big.jpg", true, true], ["huge.jpg", false, true]]);
    expect(slack.calls.filter((call) => call.method === "files").map((call) => call.params.url)).not.toContain(huge.url_private);
  });

  test("a non-image file is stored for its tile to open", async () => {
    const { t, as } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    const rider = slack.file("F1", "rider.pdf", "application/pdf", 4096);
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { subtype: "file_share", user: SAM, text: "signed copy", ts: ago(1), files: [rider] })));
    await settle(t);
    const [message] = await messages(t);
    const [row] = await listed(as, message!.conversationId);
    expect(row).toMatchObject({ text: "signed copy" });
    expect(row!.attachments).toEqual([expect.objectContaining({ filename: "rider.pdf", mimeType: "application/pdf", originalUrl: expect.any(String) })]);
  });

  test("a file the token can't read keeps its row with no storage, and a deleted file is no attachment at all", async () => {
    const { t, as } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    const files = [
      // Slack answers a URL the token can't read with its sign-in page.
      { id: "F1", name: "private.key", mimetype: "application/octet-stream", size: 10, url_private: "https://files.slack.com/files-pri/other/private.key" },
      // Slack Connect: no URLs until files.info.
      { id: "F2", name: "partner.png", mimetype: "image/png", file_access: "check_file_info" },
      { id: "F3", mode: "tombstone" },
    ];
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { subtype: "file_share", user: SAM, text: "here", ts: ago(1), files })));
    await settle(t);
    const [message] = await messages(t);
    const [row] = await listed(as, message!.conversationId);
    expect(row).toMatchObject({ text: "here" });
    expect(row!.attachments.map((a) => [a.filename, a.originalUrl, a.thumbUrl])).toEqual([["private.key", null, null], ["partner.png", null, null]]);
    expect(await t.run((ctx) => ctx.db.system.query("_storage").collect())).toEqual([]);
  });

  test("an edit that drops a file hides it", async () => {
    const { t, as } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    const ts = ago(3);
    const [a, b] = [slack.file("F1", "a.pdf", "application/pdf", 8), slack.file("F2", "b.pdf", "application/pdf", 8)];
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { subtype: "file_share", user: SAM, text: "two", ts, files: [a, b] })));
    await post(t, eventCallback("Ev2", { type: "message", subtype: "message_changed", channel: "D1", channel_type: "im",
      message: { user: SAM, text: "one", ts, edited: { ts: ago(2) }, files: [a, { id: "F2", mode: "tombstone" }] } }));
    await settle(t);
    const [message] = await messages(t);
    expect(message).toMatchObject({ attachmentGuids: [`D1:${ts}:F1`] });
    expect((await listed(as, message!.conversationId))[0]!.attachments.map((x) => x.filename)).toEqual(["a.pdf"]);
  });

  test("the files backfill gives messages stored before files their attachments, in DMs and threads, and leaves the rest alone", async () => {
    const { t, accountId, as } = await connected();
    const root = ago(30);
    const dm = slack.channel({ id: "D1", type: "im", user: SAM, messages: [{ ts: ago(40), user: SAM, text: "flyer attached" }, { ts: ago(35), user: SAM, text: "thoughts?" }] });
    const channel = slack.channel({ id: "C1", type: "channel", name: "bookings", messages: [
      { ts: root, user: SAM, text: "<@U066UCP4FS6> rider?", reply_count: 1 },
      { ts: ago(20), user: DANA, text: "here it is", thread_ts: root },
    ] });
    // Stored as Comma stored Slack before it kept files.
    await t.mutation(internal.comma.slackSync.ingestBatch, { accountId, users: [], conversations: [
      { ref: { type: "im", channel: "D1" }, members: [SAM], messages: dm.messages.map(({ ts, user, text }) => ({ ts, user, text })) },
      { ref: { type: "thread", channel: "C1", threadTs: root }, name: "bookings", messages: channel.messages.map(({ ts, user, text, thread_ts }) => ({ ts, user, text, ...(thread_ts ? { threadTs: thread_ts } : {}) })) },
    ] });
    const before = await messages(t);
    dm.messages[0]!.files = [slack.file("F1", "flyer.png", "image/png", 512)];
    channel.messages[1]!.files = [slack.file("F2", "rider.pdf", "application/pdf", 512)];
    slack.calls.length = 0;

    expect(await t.mutation(internal.comma.slackSync.startFilesBackfill, { accountId })).toEqual({ channels: 1, threads: 1 });
    await settle(t);

    expect((await attachments(t)).map((a) => [a.guid, a.originalStorageId !== undefined]).sort()).toEqual([
      [`C1:${channel.messages[1]!.ts}:F2`, true], [`D1:${dm.messages[0]!.ts}:F1`, true],
    ]);
    const after = await messages(t);
    expect(after.map(({ guid, text, sourceVersion, conversationId }) => ({ guid, text, sourceVersion, conversationId })))
      .toEqual(before.map(({ guid, text, sourceVersion, conversationId }) => ({ guid, text, sourceVersion, conversationId })));
    const dmRow = after.find((message) => message.text === "flyer attached")!;
    expect((await listed(as, dmRow.conversationId)).find((row) => row.guid === dmRow.guid)!.attachments).toHaveLength(1);
    expect(fetched().filter((method) => method === "conversations.history" || method === "conversations.replies")).toEqual(["conversations.history", "conversations.replies"]);

    slack.calls.length = 0;
    await t.mutation(internal.comma.slackSync.startFilesBackfill, { accountId });
    await settle(t);
    expect(fetched().filter((method) => method === "files"), "a second run downloads nothing again").toEqual([]);
  });
});

describe("the backstop cron", () => {
  test("is registered every 15 minutes", () => {
    expect((crons as unknown as { crons: Record<string, { schedule: unknown }> }).crons["comma-slack-backstop"]?.schedule)
      .toEqual({ type: "interval", minutes: 15 });
  });

  test("lands a message the webhook never delivered in an active conversation, and prunes old event ids", async () => {
    const { t, accountId } = await connected();
    const dm = slack.channel({ id: "D1", type: "im", user: SAM });
    dm.messages.push({ ts: ago(20), user: SAM, text: "first" });
    await post(t, eventCallback("EvOld", messageEvent("D1", "im", dm.messages[0]!)));
    await settle(t);
    dm.messages.push({ ts: ago(5), user: SAM, text: "sent while the webhook was down" });
    await t.run((ctx) => ctx.db.insert("comma_slack_events", { eventId: "EvAncient", receivedAt: Date.now() - 2 * 60 * 60_000 }));
    await t.action(internal.comma.slackSync.backstop, {});
    expect((await messages(t)).map((message) => message.text)).toEqual(["first", "sent while the webhook was down"]);
    expect((await t.run((ctx) => ctx.db.query("comma_slack_events").collect())).map((row) => row.eventId)).toEqual(["EvOld"]);
    const state = await t.run((ctx) => ctx.db.query("comma_sync_state").withIndex("by_account_key", (q) => q.eq("accountId", accountId as Id<"comma_accounts">).eq("key", "slack:backstop")).unique());
    expect(state?.lastReconcileAt).toBeGreaterThan(0);
  });

  test("discovers a brand-new DM whose webhook missed, follows active thread replies, and skips unfollowed channels", async () => {
    const { t } = await connected();
    // Existing followed DM with an active thread reply, plus an unfollowed channel, plus a brand-new DM never seen by webhook.
    const rootTs = ago(15);
    const dm1 = slack.channel({ id: "D1", type: "im", user: SAM });
    dm1.messages.push({ ts: rootTs, user: SAM, text: "root", reply_count: 1, latest_reply: ago(2) } as never);
    await post(t, eventCallback("EvInit", messageEvent("D1", "im", { ts: rootTs, user: SAM, text: "root" })));
    await settle(t);
    // Add a thread reply missed by webhook
    dm1.messages.push({ ts: ago(2), user: SAM, text: "missed reply", thread_ts: rootTs });
    // Brand-new DM never seen by webhook
    const dmNew = slack.channel({ id: "D_NEW", type: "im", user: DANA });
    dmNew.messages.push({ ts: ago(3), user: DANA, text: "brand new dm" });
    // Unfollowed channel stored in Comma
    const unfollowed = slack.channel({ id: "C_UNF", type: "channel", name: "noisy" });
    unfollowed.messages.push({ ts: ago(1), user: SAM, text: "should stay ignored" });
    await t.run(async (ctx) => {
      const account = (await ctx.db.query("comma_accounts").collect())[0]!;
      await ctx.db.insert("comma_conversations", {
        platform: "slack", accountId: account._id, conversationKey: "channel:C_UNF", displayName: "#noisy", rawDisplayName: "#noisy",
        kind: "channel", isGroup: true, participants: [], isSpam: false, hasGroupPhoto: false,
        lastMessageAt: Date.now() - 60_000, updatedAt: Date.now() - 60_000, slack: { channel: "C_UNF" },
      });
    });

    await t.action(internal.comma.slackSync.backstop, {});
    const texts = (await messages(t)).map((m) => m.text);
    expect(texts).toContain("brand new dm");
    expect(texts).toContain("missed reply");
    expect(texts).not.toContain("should stay ignored");
  });

  test("does not advance lastReconcileAt when Slack returns a transient 5xx during backstop", async () => {
    const { t, accountId } = await connected();
    const dm = slack.channel({ id: "D1", type: "im", user: SAM });
    dm.messages.push({ ts: ago(20), user: SAM, text: "first" });
    await post(t, eventCallback("EvOld", messageEvent("D1", "im", dm.messages[0]!)));
    await settle(t);
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).includes("conversations.history")) return new Response("error", { status: 503 });
      return origFetch(input, init);
    }) as typeof fetch;

    await expect(t.action(internal.comma.slackSync.backstop, {})).rejects.toThrow("http_503");
    const state = await t.run((ctx) => ctx.db.query("comma_sync_state").withIndex("by_account_key", (q) => q.eq("accountId", accountId as Id<"comma_accounts">).eq("key", "slack:backstop")).unique());
    expect(state?.lastReconcileAt).toBeUndefined();
  });

  test("defers delete and reaction events that arrive before their target message is stored", async () => {
    const { t, accountId } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    const ts = ago(1);
    // Delete and reaction arrive BEFORE the message exists in Comma.
    await post(t, eventCallback("EvReactEarly", { type: "reaction_added", user: SAM, reaction: "+1", item: { type: "message", channel: "D1", ts }, event_ts: ago(0) }));
    await post(t, eventCallback("EvDelEarly", { type: "message", subtype: "message_deleted", channel: "D1", deleted_ts: ts }));
    // Now the message lands.
    await t.mutation(internal.comma.slackSync.ingestBatch, {
      accountId, users: [{ id: SAM, name: "Sam Lee" }],
      conversations: [{ ref: { type: "im", channel: "D1" }, members: [SAM], messages: [{ ts, user: SAM, text: "soon deleted" }] }],
    });
    await settle(t);
    const [msg] = await messages(t);
    expect(msg?.retracted).toBe(true);
    const reactions = await t.run((ctx) => ctx.db.query("comma_reactions").collect());
    expect(reactions.map((r) => r.emoji)).toContain("👍");
  });

  test("parseSlackMessage preserves shared message text inside attachments", () => {
    const parsed = parseSlackMessage({
      ts: "100.1", user: SAM, text: "",
      attachments: [{ text: "Quoted message body" }, { fallback: "Fallback line" }],
    });
    expect(parsed?.text).toBe("Quoted message body\n\nFallback line");
  });

  test("a message forwarded with a comment keeps the comment and the forwarded words, not the previews beside them", () => {
    const parsed = parseSlackMessage({
      ts: "100.1", user: SAM, text: "see this <https://news.test/a>",
      attachments: [
        { is_share: true, is_msg_unfurl: true, text: "Load-in moved to 3pm" },
        { is_msg_unfurl: true, text: "A message somebody linked" }, { from_url: "https://news.test/a", text: "A long article description." },
      ],
    });
    expect(parsed?.text).toBe("see this <https://news.test/a>\n\nLoad-in moved to 3pm");
  });

  test("a link preview is never stored as something the sender typed", () => {
    const parsed = parseSlackMessage({
      ts: "100.1", user: SAM, text: "look <https://news.test/a>",
      attachments: [{ from_url: "https://news.test/a", title: "An article", text: "A long article description.", fallback: "An article" }],
    });
    expect(parsed?.text).toBe("look <https://news.test/a>");
  });

  test("backfill retries a transient network error instead of stopping permanently", async () => {
    const { t, accountId } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM, messages: [{ ts: ago(5), user: SAM, text: "recovered" }] });
    let failedOnce = false;
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      if (!failedOnce && String(input).includes("conversations.history")) {
        failedOnce = true;
        throw new Error("socket reset");
      }
      return origFetch(input, init);
    }) as typeof fetch;

    await t.mutation(internal.comma.slackSync.startBackfill, { accountId });
    await settle(t);
    expect(failedOnce).toBe(true);
    expect((await messages(t)).map((m) => m.text)).toContain("recovered");
  });
});

describe("slackRef", () => {
  const self = MILAD;
  const at = (ts: string, extra: object = {}) => ({ ts, user: SAM, text: "hi", ...extra });
  test("keeps every DM and group DM message, and a channel's only where Milad is in it or opted in; a reply is its thread's", () => {
    const rules = { self, optedIn: false, threadKnown: false };
    expect(slackRef("D1", "im", at("1.0"), rules)).toEqual({ type: "im", channel: "D1" });
    expect(slackRef("G1", "mpim", at("1.0"), rules)).toEqual({ type: "mpim", channel: "G1" });
    expect(slackRef("C1", "channel", at("1.0"), rules)).toBeNull();
    expect(slackRef("C1", "group", at("1.0", { user: self }), rules)).toEqual({ type: "thread", channel: "C1", threadTs: "1.0" });
    expect(slackRef("C1", "channel", at("2.0", { thread_ts: "1.0", threadTs: "1.0" }), rules)).toBeNull();
    expect(slackRef("C1", "channel", at("2.0", { threadTs: "1.0", text: `<@${self}|milad> ok?` }), rules)).toEqual({ type: "thread", channel: "C1", threadTs: "1.0" });
    expect(slackRef("C1", "channel", at("2.0", { threadTs: "1.0" }), { ...rules, threadKnown: true })).toEqual({ type: "thread", channel: "C1", threadTs: "1.0" });
    expect(slackRef("C1", "channel", at("1.0"), { ...rules, optedIn: true })).toEqual({ type: "channel", channel: "C1" });
    expect(slackRef("C1", "channel", at("2.0", { threadTs: "1.0" }), { ...rules, optedIn: true })).toEqual({ type: "thread", channel: "C1", threadTs: "1.0" });
    expect(slackRef("D1", "im", at("2.0", { threadTs: "1.0" }), rules)).toEqual({ type: "thread", channel: "D1", threadTs: "1.0" });
  });
});

describe("Slack's connection status", () => {
  test("the webhook marks it connected, writing at most once a minute however busy the workspace", async () => {
    const { t, accountId, as } = await connected();
    for (let index = 0; index < 5; index++) {
      await post(t, eventCallback(`Ev${index}`, messageEvent("C1", "channel", { user: SAM, text: "chatter", ts: ago(5 - index) })));
    }
    const status = await as.query(api.comma.bridgeState.routeExecutorStatus, { platform: "slack", accountId });
    expect(status).toMatchObject({ connected: true, capabilities: { executor: "slack" } });
    const rows = await t.run((ctx) => ctx.db.query("comma_bridge_state").collect());
    expect(rows).toHaveLength(1);
    const firstSeen = status!.lastSeenAt;
    vi.setSystemTime(Date.now() + 61_000);
    await post(t, eventCallback("EvLater", messageEvent("C1", "channel", { user: SAM, text: "chatter", ts: ago(0) })));
    expect((await as.query(api.comma.bridgeState.routeExecutorStatus, { platform: "slack", accountId }))!.lastSeenAt).toBeGreaterThan(firstSeen);
  });
});

describe("a Slack conversation on the per-conversation reads", () => {
  test("details and the AI thread answer for it rather than throw", async () => {
    const { t, as } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    await post(t, eventCallback("Ev1", messageEvent("D1", "im", { user: SAM, text: "hi", ts: ago(1) })));
    await settle(t);
    const [conversation] = await conversations(t);
    expect(await as.query(api.comma.conversationInfo.chatInfo, { conversationId: conversation!._id }))
      .toMatchObject({ guid: conversation!._id, isGroup: false, participants: [{ address: `slack:${SAM}`, name: "Sam Lee" }] });
    expect(await t.mutation(internal.comma.agentContext.aiThread, { conversationId: conversation!._id }))
      .toMatchObject({ route: { platform: "slack", channel: "D1" }, messages: [{ text: "hi", chatGuid: "" }] });
  });

  test("a DM thread with only Milad's reply inherits the parent DM's participants", async () => {
    const { t, accountId } = await connected();
    slack.channel({ id: "D1", type: "im", user: SAM });
    const rootTs = ago(2);
    const replyTs = ago(1);
    await t.mutation(internal.comma.slackSync.ingestBatch, {
      accountId,
      users: [],
      conversations: [
        { ref: { type: "im", channel: "D1" }, members: [SAM], messages: [{ ts: rootTs, user: SAM, text: "hello" }] },
        { ref: { type: "thread", channel: "D1", threadTs: rootTs }, messages: [{ ts: replyTs, threadTs: rootTs, user: MILAD, text: "just me replying" }] },
      ],
    });
    const thread = (await conversations(t)).find((row) => row.conversationKey === `th:D1:${rootTs}`);
    expect(thread?.participants).toEqual([{ address: `slack:${SAM}`, name: null }]);
  });
});
