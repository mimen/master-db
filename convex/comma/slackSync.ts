import { v, type Infer } from "convex/values";

import { isPendingGuid } from "../../apps/imsg/shared/pending-send";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import { slackMessage, slackRef, slackUser } from "../schema/comma/validators";

import { internalMutation } from "./changeLog";
import { isGroupKind, slack, type SlackConversationRef } from "./conversationIdentity";
import { findByKey, findMessage } from "./conversationLookup";
import { resurfaceOnMessages } from "./later";
import { MODEL_TEXT_UNSET } from "./messageShape";
import { landEcho, refreshLastMessage } from "./pendingSends";
import { schedulePersonSummaries } from "./personSummaries";
import { parseRetryAfterSeconds } from "./retryAfter";
import { slackApi, SlackApiError, type SlackParams } from "./slackApi";
import { slackToken } from "./slackAuth";
import { mentions, parseSlackMessage, parseSlackUser, selfUserId, type SlackMessage, type SlackUser } from "./slackEvents";
import { slackAttachmentGuid, writeSlackFiles } from "./slackFiles";
import { slackNames, unknownSlackUsers, upsertSlackUsers } from "./slackPeople";
import { slackDisplayText, slackModelText } from "./slackText";
import { logReplies } from "./triage";

/**
 * Reading Slack into Comma. Every path (an event, the 90-day backfill, the 15-minute backstop) fetches in an action and
 * writes through `ingestBatch`, which upserts by message id and version, so a page read twice changes nothing.
 */

const conversationBatch = v.object({
  ref: slackRef,
  /** A channel's name, for a channel or a thread in one. */
  name: v.optional(v.string()),
  /** Everyone in a DM or group DM, Milad included or not. Absent elsewhere: a thread's people are its authors. */
  members: v.optional(v.array(v.string())),
  messages: v.array(slackMessage),
});
type ConversationBatch = Infer<typeof conversationBatch>;

const tsMs = (ts: string) => Math.round(Number(ts) * 1000);
const MENTION = /<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g;
const mentionedIds = (text: string) => [...text.matchAll(MENTION)].map((match) => match[1]!);

type Conversation = Doc<"comma_conversations">;
/** One conversation's share of a batch, and for a thread the DM, group DM or channel Comma holds it in. */
type Home = ConversationBatch & { parent?: Conversation | null };

/** A thread whose DM or group DM Comma doesn't hold is a channel's, as `follows` reads it. */
export const inChannel = (parent: Conversation | null | undefined): boolean => !(parent && parent.kind !== "channel");

/** A thread Milad follows: one in a DM or group DM, or one he wrote in or is mentioned in. */
function follows(home: Home, self: string, existing: Conversation | null): boolean {
  if (!inChannel(home.parent)) return true;
  if (existing && existing.slack?.following !== false) return true;
  return home.messages.some((message) => message.user === self || mentions(message.text, self));
}

async function upsertConversation(ctx: MutationCtx, account: Doc<"comma_accounts">, self: string, home: Home) {
  const { ref } = home;
  const scope = { platform: "slack" as const, accountId: account._id };
  const parent = home.parent ?? (ref.type === "thread"
    ? (await Promise.all(slack.parentKeys(ref.channel).map((key) => findByKey(ctx, scope, key)))).find((row) => row !== null) ?? null
    : undefined);
  const conversationKey = slack.conversationKey(ref);
  const kind = slack.kind(ref);
  const existing = await findByKey(ctx, scope, conversationKey);
  const known = existing?.participants.map((participant) => participant.address.slice("slack:".length)) ?? [];
  // A thread inside a DM or group DM inherits its parent's members so a solo reply still displays the other person.
  const parentMembers = ref.type === "thread" && parent && parent.kind !== "channel"
    ? parent.participants.map((participant) => participant.address.slice("slack:".length))
    : [];
  // A channel is named by its #name, and every list read resolves each participant, so a busy channel keeps none.
  const ids = ref.type === "channel" ? []
    : [...new Set(home.members ?? [...known, ...parentMembers, ...home.messages.map((message) => message.user)])].filter((id) => id !== self);
  const participants = ids.map((id) => ({ address: `slack:${id}`, name: null }));
  // A DM is named by its person at read time; a group DM, and a thread in either, lists its members; a channel or a
  // thread in one carries the channel's name.
  const channelName = home.name ? `#${home.name}` : parent?.kind === "channel" ? parent.rawDisplayName : undefined;
  const rawDisplayName = ref.type === "im" ? undefined : ref.type === "mpim" || (parent && parent.kind !== "channel") ? ""
    : channelName ?? existing?.rawDisplayName ?? "Slack thread";
  const following = ref.type === "thread" ? follows({ ...home, parent }, self, existing) : undefined;
  const fields = {
    platform: "slack" as const, accountId: account._id, conversationKey, kind, isGroup: isGroupKind(kind),
    slack: { channel: ref.channel, ...(ref.type === "thread" ? { threadTs: ref.threadTs, following, inChannel: inChannel(parent) } : {}) },
    unlisted: following === false ? true as const : undefined,
    displayName: rawDisplayName || "Slack", ...(rawDisplayName !== undefined ? { rawDisplayName } : {}), participants, isSpam: false,
  };
  if (!existing) return await ctx.db.insert("comma_conversations", { ...fields, lastMessageAt: 0, updatedAt: Date.now() });
  const same = existing.displayName === fields.displayName && existing.rawDisplayName === fields.rawDisplayName && existing.kind === kind &&
    JSON.stringify(existing.participants) === JSON.stringify(participants) && existing.slack?.following === fields.slack.following &&
    existing.slack?.inChannel === fields.slack.inChannel && existing.unlisted === fields.unlisted;
  if (!same) await ctx.db.patch(existing._id, { ...fields, updatedAt: Date.now() });
  return existing._id;
}

const isReply = (message: SlackMessage) => message.threadTs !== undefined && message.threadTs !== message.ts;

/**
 * Where each message lives, whichever read brought it: a reply in its thread's conversation, a thread's root in the
 * DM, group DM or channel Comma holds it in (or in the thread when Comma holds none), anything else in its batch's.
 */
async function homesOf(ctx: MutationCtx, accountId: Id<"comma_accounts">, batches: ConversationBatch[]): Promise<Home[]> {
  const scope = { platform: "slack" as const, accountId };
  const parents = new Map<string, Promise<Conversation | null>>();
  const parentOf = (channel: string) => {
    if (!parents.has(channel)) {
      parents.set(channel, Promise.all(slack.parentKeys(channel).map((key) => findByKey(ctx, scope, key)))
        .then((rows) => rows.find((row) => row !== null) ?? null));
    }
    return parents.get(channel)!;
  };
  const homes = new Map<string, Home>();
  const homeFor = async (ref: SlackConversationRef, from: ConversationBatch): Promise<Home> => {
    const key = slack.conversationKey(ref);
    const own = key === slack.conversationKey(from.ref);
    if (!homes.has(key)) {
      homes.set(key, {
        ref, messages: [], ...(own && from.members ? { members: from.members } : {}),
        // A batch's channel name names every conversation of that channel it lands in.
        ...(from.name && (own || ref.type === "thread" || from.ref.type === "thread") ? { name: from.name } : {}),
        ...(ref.type === "thread" ? { parent: await parentOf(ref.channel) } : {}),
      });
    }
    return homes.get(key)!;
  };
  for (const batch of batches) {
    const { ref, messages } = batch;
    // A DM or channel read with no messages still names its members; a thread exists only once it holds one.
    if (ref.type !== "thread") await homeFor(ref, batch);
    for (const message of messages) {
      const root = ref.type === "thread" && message.ts === ref.threadTs ? await parentOf(ref.channel) : null;
      const home: SlackConversationRef = isReply(message) ? { type: "thread", channel: ref.channel, threadTs: message.threadTs! }
        : root?.slack ? slackRefOf(root) : ref;
      (await homeFor(home, batch)).messages.push(message);
    }
  }
  return [...homes.values()];
}

/** Writes users, conversations and messages. Idempotent: a message at or below its stored version is skipped. */
export const ingestBatch = internalMutation({
  args: { accountId: v.id("comma_accounts"), users: v.array(slackUser), conversations: v.array(conversationBatch) },
  returns: v.object({ written: v.number(), skipped: v.number() }),
  handler: async (ctx, { accountId, users, conversations }) => await writeSlackBatch(ctx, accountId, users, conversations),
});

/**
 * ingestBatch's write, which a confirmed send also lands through. Milad's own new message retires the pending send it
 * is the copy of, in the same write, so no frame shows both. A message stored in another conversation than its home
 * moves there, so a read never leaves a reply outside its thread or a root outside its channel.
 */
export async function writeSlackBatch(ctx: MutationCtx, accountId: Id<"comma_accounts">, users: SlackUser[], conversations: ConversationBatch[]) {
  const account = await ctx.db.get(accountId);
  if (account?.platform !== "slack") throw new Error("Not a Slack account");
  await upsertSlackUsers(ctx, users);
  const self = selfUserId(account);
  const scope = { platform: "slack" as const, accountId };
  const names = await slackNames(ctx, conversations.flatMap((batch) => batch.messages.flatMap((message) => mentionedIds(message.text))));
  const toModelText = slackModelText((id) => names.get(id));
  let written = 0;
  let skipped = 0;
  const touched = new Set<Id<"comma_conversations">>();
  const real: Pick<Doc<"comma_messages">, "conversationId" | "guid" | "dateCreated" | "isFromMe" | "sender" | "mentionsMe">[] = [];
  for (const home of await homesOf(ctx, accountId, conversations)) {
    const conversationId = await upsertConversation(ctx, account, self, home);
    for (const message of home.messages) {
      const display = slackDisplayText(message.text, (id) => names.get(id));
      const files = message.files ?? [];
      const guid = slack.messageGuid(home.ref.channel, message.ts);
      const attachmentGuids = files.map((file) => slackAttachmentGuid(guid, file.id));
      const row = {
        platform: "slack" as const, accountId, conversationId, guid,
        dateCreated: tsMs(message.ts), isFromMe: message.user === self, sender: { address: `slack:${message.user}`, name: null },
        text: display.text, mentions: display.mentions, mentionsMe: mentions(message.text, self),
        ...toModelText({ text: message.text, ts: message.ts, ...(message.threadTs ? { thread_ts: message.threadTs } : {}) }),
        edited: message.editedTs !== undefined, ...(message.editedTs ? { dateEdited: tsMs(message.editedTs) } : {}),
        retracted: false, isGroupEvent: false, attachmentGuids, sourceVersion: message.editedTs ? tsMs(message.editedTs) : 0,
        ...(message.clientKey ? { clientKey: message.clientKey } : {}),
      };
      const existing = await findMessage(ctx, scope, row.guid);
      const moved = existing !== null && existing.conversationId !== conversationId;
      if (existing && (existing.retracted || (!moved && existing.sourceVersion >= row.sourceVersion))) {
        // A message stored before Comma kept Slack's files gets them from any later read, which the files backfill relies on.
        if (!existing.retracted && files.length && !existing.attachmentGuids.length) {
          await ctx.db.patch(existing._id, { attachmentGuids });
          await writeSlackFiles(ctx, accountId, existing.conversationId, guid, files);
          touched.add(existing.conversationId);
        }
        skipped++;
        continue;
      }
      if (files.length || existing?.attachmentGuids.length) await writeSlackFiles(ctx, accountId, conversationId, guid, files);
      if (existing) {
        await ctx.db.patch(existing._id, { ...MODEL_TEXT_UNSET, ...row });
        touched.add(existing.conversationId);
      } else {
        await ctx.db.insert("comma_messages", row);
        if (row.isFromMe) await landEcho(ctx, row);
      }
      written++;
      touched.add(conversationId);
      real.push(row);
    }
  }
  for (const conversationId of touched) {
    await refreshLastMessage(ctx, conversationId);
    await countReplies(ctx, accountId, conversationId);
  }
  await logReplies(ctx, real);
  await resurfaceOnMessages(ctx, real);
  await schedulePersonSummaries(ctx, real);
  return { written, skipped };
}

/** Stamps the thread's reply count on its root, wherever the root lives. Nothing happens for a conversation that isn't a thread. */
export async function countReplies(ctx: MutationCtx, accountId: Id<"comma_accounts">, conversationId: Id<"comma_conversations">): Promise<void> {
  const thread = (await ctx.db.get(conversationId))?.slack;
  if (!thread?.threadTs) return;
  const rootGuid = slack.messageGuid(thread.channel, thread.threadTs);
  let replyCount = 0;
  for await (const message of ctx.db.query("comma_messages").withIndex("by_conversation_date", (q) => q.eq("conversationId", conversationId))) {
    if (!message.retracted && message.guid !== rootGuid && !isPendingGuid(message.guid)) replyCount++;
  }
  const root = await findMessage(ctx, { platform: "slack", accountId }, rootGuid);
  if (root && root.replyCount !== replyCount) await ctx.db.patch(root._id, { replyCount });
}

/** The Slack conversation a Comma conversation reads from. */
export function slackRefOf(conversation: Pick<Doc<"comma_conversations">, "kind" | "slack">): SlackConversationRef {
  if (!conversation.slack) throw new Error("Not a Slack conversation");
  const { channel, threadTs } = conversation.slack;
  if (threadTs) return { type: "thread", channel, threadTs };
  return { type: conversation.kind === "dm" ? "im" : conversation.kind === "channel" ? "channel" : "mpim", channel };
}

export const unknownUsers = internalQuery({
  args: { userIds: v.array(v.string()) },
  returns: v.array(v.string()),
  handler: async (ctx, { userIds }) => await unknownSlackUsers(ctx, userIds),
});

type Cursored = { response_metadata?: { next_cursor?: string } };
const nextCursor = (page: Cursored) => page.response_metadata?.next_cursor || undefined;
const parsed = (raw: unknown[] | undefined) => (raw ?? []).map(parseSlackMessage).filter((message): message is SlackMessage => message !== null);

/** A DM's other person, a group DM's members, or a channel's name. */
async function channelInfo(token: string, channel: string): Promise<{ name?: string; members?: string[] }> {
  const { channel: info } = await slackApi<{ channel: { is_im?: boolean; is_mpim?: boolean; user?: string; name?: string } }>(
    "conversations.info", { channel }, token);
  if (info.is_im) return { members: info.user ? [info.user] : [] };
  if (info.is_mpim) return { members: (await slackApi<{ members: string[] }>("conversations.members", { channel, limit: 200 }, token)).members };
  return info.name ? { name: info.name } : {};
}

async function page(method: "conversations.history" | "conversations.replies", params: SlackParams, token: string) {
  const result = await slackApi<{ messages?: unknown[] } & Cursored>(method, { limit: 200, ...params }, token);
  return { messages: parsed(result.messages), raw: result.messages ?? [], cursor: nextCursor(result) };
}

/** Looks up the people a batch names that the graph lacks, then writes it. */
async function ingest(ctx: ActionCtx, token: string, accountId: Id<"comma_accounts">, conversations: ConversationBatch[]) {
  const ids = conversations.flatMap((batch) => [...(batch.members ?? []), ...batch.messages.flatMap((message) => [message.user, ...mentionedIds(message.text)])]);
  const unknown = await ctx.runQuery(internal.comma.slackSync.unknownUsers, { userIds: ids });
  const users = (await Promise.all(unknown.map((user) => slackApi<{ user: unknown }>("users.info", { user }, token)
    .then((result) => parseSlackUser(result.user), () => null)))).filter((user) => user !== null);
  return await ctx.runMutation(internal.comma.slackSync.ingestBatch, { accountId, users, conversations });
}

/** How long each retry of a failed event read waits. After the last, the event's own message is written without the read. */
const EVENT_RETRY_MS = [5_000, 30_000, 120_000];

/** One qualified event. A conversation Comma has not seen gets its name and members, and a new thread arrives whole. */
export const ingestEvent = internalAction({
  args: { accountId: v.id("comma_accounts"), ref: slackRef, isNew: v.boolean(), message: slackMessage, attempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { accountId, ref, isNew, message, attempt = 0 }) => {
    const token = await slackToken(ctx, accountId);
    if (!token) return null;
    // The webhook already recorded the event id, so nothing else brings this message again: a failed read is retried,
    // and after the last retry the message is written as the event carried it.
    let batch: ConversationBatch = { ref, messages: [message] };
    try {
      const info = isNew ? await channelInfo(token, ref.channel) : {};
      const messages = isNew && ref.type === "thread" ? await threadMessages(token, ref.channel, ref.threadTs) : [message];
      batch = { ref, ...info, messages };
      await ingest(ctx, token, accountId, [batch]);
      return null;
    } catch (error) {
      const wait = EVENT_RETRY_MS[attempt];
      if (wait !== undefined) {
        const asked = error instanceof SlackApiError && error.retryAfterSeconds !== undefined
          ? parseRetryAfterSeconds(String(error.retryAfterSeconds)) * 1000
          : 0;
        await ctx.scheduler.runAfter(Math.max(wait, asked), internal.comma.slackSync.ingestEvent, { accountId, ref, isNew, message, attempt: attempt + 1 });
        return null;
      }
    }
    await ingest(ctx, token, accountId, [batch]);
    return null;
  },
});

async function threadMessages(token: string, channel: string, ts: string): Promise<SlackMessage[]> {
  const messages: SlackMessage[] = [];
  let cursor: string | undefined;
  do {
    const result = await page("conversations.replies", { channel, ts, cursor }, token);
    messages.push(...result.messages);
    cursor = result.cursor;
  } while (cursor);
  return messages;
}

// ---- Backfill: 90 days, one Slack page per step, its state in comma_sync_state. ----

const BACKFILL_KEY = "slack:backfill";
const BACKSTOP_KEY = "slack:backstop";
const BACKFILL_DAYS = 90;
/** Slack's history and replies reads allow about 50 a minute; users.list and search allow 20. */
const STEP_MS = 1_500;
const TIER2_STEP_MS = 3_500;

/** `oldest`, in Slack seconds, overrides the run's for this channel. */
type Channel = { id: string; type: "im" | "mpim" | "channel"; name?: string; members?: string[]; oldest?: string };
/** A thread to read whole, and the conversation its read lands through: its DM, group DM or channel, or the thread itself. */
type Thread = { channel: string; ts: string; into: "im" | "mpim" | "channel" | "thread" };
export type BackfillState = {
  run: string;
  step: "users" | "conversations" | "history" | "search" | "replies" | "done";
  cursor?: string;
  /** Slack seconds; nothing older is read. */
  oldest: string;
  optedIn: string[];
  channels: Channel[];
  threads: Thread[];
  query?: number;
  page?: number;
  /** One channel opted in to: its history and its threads, with no search. */
  channelOnly?: boolean;
  /** Re-reads users.list alone, so every Slack identity's name and picture are current. */
  usersOnly?: boolean;
  /** Consecutive transient errors on the current step, cleared on progress. */
  failures?: number;
  /** Consecutive rate limits on the current step, cleared on progress. */
  rateLimits?: number;
};

async function syncRow(ctx: Pick<QueryCtx, "db">, accountId: Id<"comma_accounts">, key: string) {
  return await ctx.db.query("comma_sync_state").withIndex("by_account_key", (q) => q.eq("accountId", accountId).eq("key", key)).unique();
}

async function writeSync(ctx: MutationCtx, accountId: Id<"comma_accounts">, key: string, fields: { cursor?: string; lastReconcileAt?: number }) {
  const row = await syncRow(ctx, accountId, key);
  if (row) await ctx.db.patch(row._id, { ...fields, updatedAt: Date.now() });
  else await ctx.db.insert("comma_sync_state", { accountId, key, ...fields, updatedAt: Date.now() });
}

async function startRun(
  ctx: MutationCtx, accountId: Id<"comma_accounts">, key: string,
  fields: Pick<BackfillState, "step" | "optedIn" | "channels" | "channelOnly" | "usersOnly"> & Partial<Pick<BackfillState, "threads">>,
) {
  const now = Date.now();
  const state: BackfillState = { run: String(now), oldest: String(Math.floor((now - BACKFILL_DAYS * 86_400_000) / 1000)), threads: [], ...fields };
  await writeSync(ctx, accountId, key, { cursor: JSON.stringify(state) });
  await ctx.scheduler.runAfter(0, internal.comma.slackSync.backfill, { accountId, run: state.run, key });
}

/** Starts a fresh backfill; a run still going from before stops at its next step. Connecting Slack calls this. */
export const startBackfill = internalMutation({
  args: { accountId: v.id("comma_accounts") },
  returns: v.null(),
  handler: async (ctx, { accountId }) => {
    const account = await ctx.db.get(accountId);
    if (!account) return null;
    await startRun(ctx, accountId, BACKFILL_KEY, { step: "users", optedIn: account.slackChannels ?? [], channels: [] });
    return null;
  },
});

/** Re-reads every connected workspace's users.list under `slack:backfill:users`, one paced page per step. Run by hand. */
export const refreshUsers = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const accounts = (await ctx.db.query("comma_accounts").withIndex("by_platform_externalId", (q) => q.eq("platform", "slack")).collect())
      .filter((account) => account.credentials);
    for (const account of accounts) await startRun(ctx, account._id, `${BACKFILL_KEY}:users`, { step: "users", optedIn: [], channels: [], usersOnly: true });
    return accounts.length;
  },
});

/** Reads 90 days of one channel just opted in to, and its threads, under its own sync row (`slack:backfill:<channel>`). */
export async function startChannelBackfill(ctx: MutationCtx, accountId: Id<"comma_accounts">, channel: { id: string; name: string }) {
  await startRun(ctx, accountId, `${BACKFILL_KEY}:${channel.id}`, {
    step: "history", optedIn: [channel.id], channels: [{ id: channel.id, type: "channel", name: channel.name }], channelOnly: true,
  });
}

/** Stops an in-flight per-channel backfill when the user unfollows the channel. */
export async function stopChannelBackfill(ctx: MutationCtx, accountId: Id<"comma_accounts">, channelId: string) {
  const existing = await syncRow(ctx, accountId, `${BACKFILL_KEY}:${channelId}`);
  if (existing) await ctx.db.delete(existing._id);
}

/**
 * Re-reads every Slack conversation Comma holds from its oldest stored message, so messages stored before Comma kept
 * Slack's files get them. Same steps and pacing as the backfill, under `slack:backfill:files`. A channel no longer
 * followed is left out: reading it again would import what its unfollow stopped.
 */
export const startFilesBackfill = internalMutation({
  args: { accountId: v.id("comma_accounts") },
  returns: v.object({ channels: v.number(), threads: v.number() }),
  handler: async (ctx, { accountId }) => {
    const account = await ctx.db.get(accountId);
    if (account?.platform !== "slack") throw new Error("Not a Slack account");
    const channels: Channel[] = [];
    const threads: Thread[] = [];
    for await (const conversation of ctx.db.query("comma_conversations")
      .withIndex("by_platform_account_key", (q) => q.eq("platform", "slack").eq("accountId", accountId))) {
      if (!conversation.slack) continue;
      const first = await ctx.db.query("comma_messages").withIndex("by_conversation_date", (q) => q.eq("conversationId", conversation._id)).first();
      if (!first) continue;
      const ref = slackRefOf(conversation);
      if (ref.type === "thread") threads.push({ channel: ref.channel, ts: ref.threadTs, into: "thread" });
      else if (ref.type !== "channel" || account.slackChannels?.includes(ref.channel)) {
        channels.push({ id: ref.channel, type: ref.type, oldest: (first.dateCreated / 1000 - 1).toFixed(6) });
      }
    }
    await startRun(ctx, accountId, `${BACKFILL_KEY}:files`, { step: "history", optedIn: [], channels, threads, channelOnly: true });
    return { channels: channels.length, threads: threads.length };
  },
});

export const backfillState = internalQuery({
  args: { accountId: v.id("comma_accounts"), key: v.optional(v.string()) },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { accountId, key }) => (await syncRow(ctx, accountId, key ?? BACKFILL_KEY))?.cursor ?? null,
});

export const saveBackfill = internalMutation({
  args: { accountId: v.id("comma_accounts"), run: v.string(), state: v.string(), key: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { accountId, run, state, key = BACKFILL_KEY }) => {
    const current = (await syncRow(ctx, accountId, key))?.cursor;
    if (!current || (JSON.parse(current) as BackfillState).run !== run) return false;
    await writeSync(ctx, accountId, key, { cursor: state });
    return true;
  },
});

/** Runs one step, saves where it got to, and schedules the next. A rate limit waits as long as Slack asks. */
export const backfill = internalAction({
  args: { accountId: v.id("comma_accounts"), run: v.string(), key: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { accountId, run, key }) => {
    const stored = await ctx.runQuery(internal.comma.slackSync.backfillState, { accountId, key });
    const state = stored ? (JSON.parse(stored) as BackfillState) : null;
    if (!state || state.run !== run || state.step === "done") return null;
    const token = await slackToken(ctx, accountId);
    if (!token) return null;
    let next: BackfillState;
    let delay = state.step === "search" || state.step === "users" ? TIER2_STEP_MS : STEP_MS;
    try {
      const advanced = await backfillStep(ctx, token, accountId, state);
      next = { ...advanced, failures: undefined, rateLimits: undefined };
    } catch (error) {
      if (error instanceof SlackApiError && error.code === "ratelimited") {
        const rateLimits = (state.rateLimits ?? 0) + 1;
        if (rateLimits >= BACKFILL_RATE_LIMITS) throw error;
        next = { ...state, rateLimits };
        delay = parseRetryAfterSeconds(error.retryAfterSeconds !== undefined ? String(error.retryAfterSeconds) : null) * 1000;
      } else {
        const failures = (state.failures ?? 0) + 1;
        if (failures >= BACKFILL_RETRIES) throw error;
        next = { ...state, failures };
        delay = BACKFILL_RETRY_MS[Math.min(failures - 1, BACKFILL_RETRY_MS.length - 1)]!;
      }
    }
    if (!(await ctx.runMutation(internal.comma.slackSync.saveBackfill, { accountId, run, state: JSON.stringify(next), key }))) return null;
    if (next.step !== "done") await ctx.scheduler.runAfter(delay, internal.comma.slackSync.backfill, { accountId, run, key });
    return null;
  },
});

const BACKFILL_RETRIES = 5;
const BACKFILL_RATE_LIMITS = 20;
const BACKFILL_RETRY_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
const TRANSIENT_SLACK_CODES = new Set(["ratelimited", "internal_error", "fatal_error", "request_timeout", "service_unavailable"]);

/** Slack refused one channel or thread permanently (archived, left, gone): skip it, but rethrow temporary failures so backstop does not advance past them. */
async function orSkip<T>(read: () => Promise<T>, skipped: T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof SlackApiError && !TRANSIENT_SLACK_CODES.has(error.code) && !error.code.startsWith("http_5")) return skipped;
    throw error;
  }
}

const day = (seconds: string) => new Date(Number(seconds) * 1000).toISOString().slice(0, 10);

export async function backfillStep(ctx: ActionCtx, token: string, accountId: Id<"comma_accounts">, state: BackfillState): Promise<BackfillState> {
  switch (state.step) {
    case "users": {
      const result = await slackApi<{ members?: { is_bot?: boolean; deleted?: boolean }[] } & Cursored>("users.list", { limit: 200, cursor: state.cursor }, token);
      const users = (result.members ?? []).filter((member) => !member.is_bot).map(parseSlackUser).filter((user) => user !== null);
      await ctx.runMutation(internal.comma.slackSync.ingestBatch, { accountId, users, conversations: [] });
      const cursor = nextCursor(result);
      if (cursor) return { ...state, cursor };
      return { ...state, step: state.usersOnly ? "done" : "conversations", cursor: undefined };
    }
    case "conversations": {
      const result = await slackApi<{ channels?: { id: string; is_im?: boolean; is_mpim?: boolean; user?: string; name?: string }[] } & Cursored>(
        "users.conversations", { types: "im,mpim,public_channel,private_channel", exclude_archived: true, limit: 200, cursor: state.cursor }, token);
      const channels = (result.channels ?? []).flatMap((channel): Channel[] => {
        if (channel.is_im) return [{ id: channel.id, type: "im", members: channel.user ? [channel.user] : [] }];
        if (channel.is_mpim) return [{ id: channel.id, type: "mpim" }];
        return state.optedIn.includes(channel.id) ? [{ id: channel.id, type: "channel", ...(channel.name ? { name: channel.name } : {}) }] : [];
      });
      const cursor = nextCursor(result);
      return { ...state, channels: [...state.channels, ...channels], ...(cursor ? { cursor } : { step: "history", cursor: undefined }) };
    }
    case "history": {
      const [channel, ...rest] = state.channels;
      if (!channel) return state.channelOnly ? { ...state, step: "replies", cursor: undefined } : { ...state, step: "search", cursor: undefined, query: 0, page: 1 };
      const members = channel.type === "mpim" && !channel.members
        ? await orSkip(async () => (await channelInfo(token, channel.id)).members ?? [], []) : channel.members;
      const result = await orSkip(() => page("conversations.history", { channel: channel.id, oldest: channel.oldest ?? state.oldest, cursor: state.cursor }, token),
        { messages: [], raw: [], cursor: undefined });
      const ref: SlackConversationRef = { type: channel.type, channel: channel.id };
      await ingest(ctx, token, accountId, [{ ref, ...(channel.name ? { name: channel.name } : {}), ...(members ? { members } : {}), messages: result.messages }]);
      // Every thread in a DM, group DM or opted-in channel is read whole; elsewhere search finds the ones Milad is in.
      const queued = new Set(state.threads.map((thread) => `${thread.channel}:${thread.ts}`));
      const threads = result.raw.flatMap((raw): Thread[] => {
        const root = raw as { ts?: string; reply_count?: number };
        return root.ts && root.reply_count && !queued.has(`${channel.id}:${root.ts}`) ? [{ channel: channel.id, ts: root.ts, into: channel.type }] : [];
      });
      const updated = { ...channel, ...(members ? { members } : {}) };
      return result.cursor
        ? { ...state, cursor: result.cursor, channels: [updated, ...rest], threads: [...state.threads, ...threads] }
        : { ...state, cursor: undefined, channels: rest, threads: [...state.threads, ...threads] };
    }
    case "search": {
      const account = await ctx.runQuery(internal.comma.slackSync.accountSelf, { accountId });
      const queries = [`from:<@${account}> after:${day(state.oldest)}`, `<@${account}> after:${day(state.oldest)}`];
      const query = state.query ?? 0;
      const pageNumber = state.page ?? 1;
      const result = await slackApi<{ messages?: { matches?: { ts: string; permalink?: string; channel?: { id: string; is_im?: boolean; is_mpim?: boolean } }[]; paging?: { pages?: number } } }>(
        "search.messages", { query: queries[query], count: 100, page: pageNumber, sort: "timestamp" }, token);
      const seen = new Set(state.threads.map((thread) => `${thread.channel}:${thread.ts}`));
      const threads = (result.messages?.matches ?? []).flatMap((match): Thread[] => {
        if (!match.channel || match.channel.is_im || match.channel.is_mpim) return [];
        const root = match.permalink ? new URL(match.permalink).searchParams.get("thread_ts") ?? match.ts : match.ts;
        const key = `${match.channel.id}:${root}`;
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ channel: match.channel.id, ts: root, into: "thread" }];
      });
      const more = pageNumber < (result.messages?.paging?.pages ?? 1);
      const advance = more ? { page: pageNumber + 1 } : query + 1 < queries.length ? { query: query + 1, page: 1 } : { step: "replies" as const };
      return { ...state, threads: [...state.threads, ...threads], ...advance };
    }
    case "replies": {
      const [thread, ...rest] = state.threads;
      if (!thread) return { ...state, step: "done", cursor: undefined };
      const ref: SlackConversationRef = thread.into === "thread" ? { type: "thread", channel: thread.channel, threadTs: thread.ts } : { type: thread.into, channel: thread.channel };
      const info = thread.into === "thread" && !state.cursor ? await orSkip(() => channelInfo(token, thread.channel), {}) : {};
      const result = await orSkip(() => page("conversations.replies", { channel: thread.channel, ts: thread.ts, cursor: state.cursor }, token),
        { messages: [], raw: [], cursor: undefined });
      await ingest(ctx, token, accountId, [{ ref, ...info, messages: result.messages }]);
      return result.cursor ? { ...state, cursor: result.cursor } : { ...state, cursor: undefined, threads: rest };
    }
    case "done":
      return state;
  }
}

export const accountSelf = internalQuery({
  args: { accountId: v.id("comma_accounts") },
  returns: v.string(),
  handler: async (ctx, { accountId }) => {
    const account = await ctx.db.get(accountId);
    if (!account) throw new Error("Account not found");
    return selfUserId(account);
  },
});

// ---- Backstop: every 15 minutes, re-read recent history of active conversations. ----

const BACKSTOP_ACTIVE_MS = 7 * 86_400_000;
const BACKSTOP_LIMIT = 30;
/** Read a little before the last run, so a message that landed during it is not missed. */
const BACKSTOP_OVERLAP_MS = 5 * 60_000;
/** Slack retries an event for minutes, not hours. */
const EVENT_ID_TTL_MS = 60 * 60_000;

export const backstopTargets = internalQuery({
  args: {},
  returns: v.array(v.object({
    accountId: v.id("comma_accounts"), since: v.number(), refs: v.array(slackRef),
    skip: v.array(v.string()), knownDms: v.optional(v.array(v.string())),
  })),
  handler: async (ctx) => {
    const now = Date.now();
    const accounts = (await ctx.db.query("comma_accounts").withIndex("by_platform_externalId", (q) => q.eq("platform", "slack")).collect())
      .filter((account) => account.credentials !== undefined);
    return await Promise.all(accounts.map(async (account) => {
      const stateRow = await syncRow(ctx, account._id, BACKSTOP_KEY);
      const last = stateRow?.lastReconcileAt ?? now - 60 * 60_000;
      const knownDms = stateRow?.cursor ? (JSON.parse(stateRow.cursor) as string[]) : undefined;
      const optedIn = new Set(account.slackChannels ?? []);
      const recent = await ctx.db.query("comma_conversations").withIndex("by_platform_account_lastMessageAt",
        (q) => q.eq("platform", "slack").eq("accountId", account._id).gt("lastMessageAt", now - BACKSTOP_ACTIVE_MS))
        .order("desc").filter((q) => q.neq(q.field("slack"), undefined)).take(BACKSTOP_LIMIT);
      const refs = recent.map(slackRefOf);
      const skip = recent.flatMap((row) => {
        if (!row.slack) return [];
        if (row.kind === "channel" && !optedIn.has(row.slack.channel)) return [`channel:${row.slack.channel}`];
        if (row.kind === "thread" && row.slack.following === false && !optedIn.has(row.slack.channel)) {
          return [`thread:${row.slack.channel}:${row.slack.threadTs}`];
        }
        return [];
      });
      return { accountId: account._id, since: last - BACKSTOP_OVERLAP_MS, refs, skip, ...(knownDms ? { knownDms } : {}) };
    }));
  },
});

/** First-run seed helper: returns which DM/MPIM channel ids from Slack are not yet stored as conversations. */
export const unheldDms = internalQuery({
  args: {
    accountId: v.id("comma_accounts"),
    candidates: v.array(v.object({ id: v.string(), type: v.union(v.literal("im"), v.literal("mpim")) })),
  },
  returns: v.array(v.string()),
  handler: async (ctx, { accountId, candidates }) => {
    const scope = { platform: "slack" as const, accountId };
    const missing: string[] = [];
    for (const candidate of candidates) {
      const key = slack.conversationKey({ type: candidate.type, channel: candidate.id });
      if (!(await findByKey(ctx, scope, key))) missing.push(candidate.id);
    }
    return missing;
  },
});

export const finishBackstop = internalMutation({
  args: { accountId: v.id("comma_accounts"), at: v.number(), knownDms: v.optional(v.array(v.string())) },
  returns: v.null(),
  handler: async (ctx, { accountId, at, knownDms }) => {
    await writeSync(ctx, accountId, BACKSTOP_KEY, { lastReconcileAt: at, ...(knownDms ? { cursor: JSON.stringify(knownDms) } : {}) });
    return null;
  },
});

export const pruneEvents = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const old = await ctx.db.query("comma_slack_events").withIndex("by_receivedAt", (q) => q.lt("receivedAt", Date.now() - EVENT_ID_TTL_MS)).take(500);
    for (const row of old) await ctx.db.delete(row._id);
    if (old.length === 500) await ctx.scheduler.runAfter(0, internal.comma.slackSync.pruneEvents, {});
    return null;
  },
});

const refSkipKey = (ref: SlackConversationRef) =>
  ref.type === "thread" ? `thread:${ref.channel}:${ref.threadTs}` : `${ref.type}:${ref.channel}`;

/** The cron: anything the webhook missed in an active conversation (or a brand-new DM) lands within 15 minutes. */
export const backstop = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await ctx.runMutation(internal.comma.slackSync.pruneEvents, {});
    const failures: unknown[] = [];
    for (const { accountId, since, refs, skip, knownDms } of await ctx.runQuery(internal.comma.slackSync.backstopTargets, {})) {
      try {
        const token = await slackToken(ctx, accountId);
        if (!token) continue;
        const startedAt = Date.now();
        const oldest = (since / 1000).toFixed(6);
        const skipped = new Set(skip);
        const allRefs: { ref: SlackConversationRef; members?: string[] }[] = refs
          .filter((ref) => !skipped.has(refSkipKey(ref)))
          .map((ref) => ({ ref }));
        const dmIds: string[] = [];
        const listedDms: { id: string; type: "im" | "mpim"; user?: string }[] = [];
        // Discover any brand-new DMs or group DMs whose initial webhook event failed.
        try {
          let dmCursor: string | undefined;
          do {
            const listed = await slackApi<{ channels?: { id: string; is_im?: boolean; is_mpim?: boolean; user?: string }[] } & Cursored>(
              "users.conversations", { types: "im,mpim", exclude_archived: true, limit: 200, cursor: dmCursor }, token);
            for (const ch of listed.channels ?? []) {
              if (!ch.is_im && !ch.is_mpim) continue;
              dmIds.push(ch.id);
              listedDms.push({ id: ch.id, type: ch.is_im ? "im" : "mpim", ...(ch.user ? { user: ch.user } : {}) });
            }
            dmCursor = nextCursor(listed);
          } while (dmCursor);
        } catch (error) {
          if (!(error instanceof SlackApiError && !TRANSIENT_SLACK_CODES.has(error.code) && !error.code.startsWith("http_5"))) throw error;
        }
        const inRefs = new Set(allRefs.filter(({ ref }) => ref.type === "im" || ref.type === "mpim").map(({ ref }) => ref.channel));
        const newDmSet = knownDms
          ? new Set(listedDms.map((dm) => dm.id).filter((id) => !knownDms.includes(id) && !inRefs.has(id)))
          : listedDms.length
            ? new Set(await ctx.runQuery(internal.comma.slackSync.unheldDms, {
                accountId,
                candidates: listedDms.filter((dm) => !inRefs.has(dm.id)).map(({ id, type }) => ({ id, type })),
              }))
            : new Set<string>();
        for (const dm of listedDms) {
          if (!newDmSet.has(dm.id)) continue;
          if (dm.type === "im") allRefs.push({ ref: { type: "im", channel: dm.id }, ...(dm.user ? { members: [dm.user] } : {}) });
          else allRefs.push({ ref: { type: "mpim", channel: dm.id } });
        }
        const seenThreads = new Set(allRefs.flatMap(({ ref }) => ref.type === "thread" ? [`${ref.channel}:${ref.threadTs}`] : []));
        const extraThreads: Extract<SlackConversationRef, { type: "thread" }>[] = [];
        for (const { ref, members } of allRefs) {
          let cursor: string | undefined;
          let pages = 0;
          do {
            const result = await orSkip(() => ref.type === "thread"
              ? page("conversations.replies", { channel: ref.channel, ts: ref.threadTs, oldest, cursor }, token)
              : page("conversations.history", { channel: ref.channel, oldest, cursor }, token), { messages: [], raw: [], cursor: undefined });
            if (result.messages.length) {
              const info = !members && ref.type === "mpim" && newDmSet.has(ref.channel)
                ? await orSkip(() => channelInfo(token, ref.channel), {}) : {};
              await ingest(ctx, token, accountId, [{ ref, ...info, ...(members ? { members } : {}), messages: result.messages }]);
            }
            if (ref.type !== "thread") {
              for (const raw of result.raw) {
                const root = raw as { ts?: string; reply_count?: number; latest_reply?: string };
                const key = root.ts ? `${ref.channel}:${root.ts}` : "";
                if (root.ts && root.reply_count && (!root.latest_reply || Number(root.latest_reply) * 1000 >= since) && !seenThreads.has(key)) {
                  seenThreads.add(key);
                  extraThreads.push({ type: "thread", channel: ref.channel, threadTs: root.ts });
                }
              }
            }
            cursor = result.cursor;
            pages++;
          } while (cursor && pages < 5);
        }
        for (const threadRef of extraThreads) {
          let cursor: string | undefined;
          let pages = 0;
          do {
            const result = await orSkip(() => page("conversations.replies", { channel: threadRef.channel, ts: threadRef.threadTs, oldest, cursor }, token),
              { messages: [], raw: [], cursor: undefined });
            if (result.messages.length) await ingest(ctx, token, accountId, [{ ref: threadRef, messages: result.messages }]);
            cursor = result.cursor;
            pages++;
          } while (cursor && pages < 5);
        }
        await ctx.runMutation(internal.comma.slackSync.finishBackstop, { accountId, at: startedAt, ...(dmIds.length ? { knownDms: dmIds } : {}) });
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, `${failures.length} Slack account(s) failed, first: ${String(failures[0])}`);
    return null;
  },
});
