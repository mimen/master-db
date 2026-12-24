import { v, type Infer } from "convex/values";

import { accountStatusKey } from "../../apps/imsg/shared/executors";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import { sameFields } from "../_lib/sameFields";
import { recomputePersonAggregates } from "../identity/internal";
import { gmailMessageValue } from "../schema/comma/validators";

import { isSelf } from "./accounts";
import { publishExecutorStatus } from "./bridgeState";
import { internalMutation, patchUnseen } from "./changeLog";
import { gmail } from "./conversationIdentity";
import { findByKey, findMessage } from "./conversationLookup";
import { GMAIL_API, googleApi, GoogleApiError } from "./gmailApi";
import { writeGmailFiles } from "./gmailFiles";
import { METADATA_HEADERS, parseGmailMessage, type EmailAddress, type RawGmailMessage } from "./gmailMessage";
import { gmailToken, pushTopic } from "./googleAuth";
import { resurfaceOnMessages } from "./later";
import { MODEL_TEXT_UNSET } from "./messageShape";
import { refreshLastMessage } from "./pendingSends";
import { personForNormalized } from "./personLookup";
import { schedulePersonSummaries } from "./personSummaries";
import { logReplies, settleConversation, unsettleConversation } from "./triage";

/**
 * Reading a Gmail mailbox into Comma. Every path (a push nudge, the 5-minute backstop, the paged backfill, a full
 * resync) reads whole threads in an action and writes each through `ingestThread`, which skips messages it holds and
 * retracts ones Gmail no longer returns. A thread's Inbox label is its settle state: archived in Gmail is settled in Comma.
 */

type GmailMessageValue = Infer<typeof gmailMessageValue>;

/** A thread lists at most this many people; a mailing list's hundred recipients would slow every list read. */
const MAX_PARTICIPANTS = 20;

async function syncRow(ctx: Pick<QueryCtx, "db">, accountId: Id<"comma_accounts">, key: string) {
  return await ctx.db.query("comma_sync_state").withIndex("by_account_key", (q) => q.eq("accountId", accountId).eq("key", key)).unique();
}

async function writeSync(ctx: MutationCtx, accountId: Id<"comma_accounts">, key: string, fields: { cursor?: string; lastReconcileAt?: number; lastEventAt?: number }) {
  const row = await syncRow(ctx, accountId, key);
  if (row) await ctx.db.patch(row._id, { ...fields, updatedAt: Date.now() });
  else await ctx.db.insert("comma_sync_state", { accountId, key, ...fields, updatedAt: Date.now() });
}

export async function gmailAccount(ctx: Pick<QueryCtx, "db">, accountId: Id<"comma_accounts">): Promise<Doc<"comma_accounts">> {
  const account = await ctx.db.get(accountId);
  if (account?.platform !== "gmail") throw new Error("Not a Gmail account");
  return account;
}

/** A sender as an email identity, joined to the person who already has that exact address under any handle kind. */
async function upsertEmailSender(ctx: MutationCtx, sender: EmailAddress): Promise<void> {
  const known = await ctx.db.query("identities")
    .withIndex("by_kind_normalized", (q) => q.eq("kind", "email").eq("normalized", sender.address)).first();
  const now = new Date().toISOString();
  if (known) {
    if (!known.display_name && sender.name) await ctx.db.patch(known._id, { display_name: sender.name, updated_at: now });
    return;
  }
  const person = await personForNormalized(ctx, sender.address);
  await ctx.db.insert("identities", {
    ...(person ? { person_id: person._id } : {}), kind: "email", value: sender.address, normalized: sender.address, network: "gmail",
    ...(sender.name ? { display_name: sender.name } : {}), message_count: 0, chat_count: 0, is_self: false, source: "gmail",
    first_seen_at: now, last_seen_at: now, created_at: now, updated_at: now,
  });
  if (person) await recomputePersonAggregates(ctx, person._id);
}

const participantsOf = (account: Doc<"comma_accounts">, messages: readonly GmailMessageValue[]) => [...new Map(messages
  .flatMap((message) => [message.from, ...message.to, ...message.cc])
  .filter((address) => !isSelf(account, address.address))
  .map((address) => [address.address, { address: address.address, name: null }])).values()].slice(0, MAX_PARTICIPANTS);

/**
 * Writes one thread: the conversation, new messages, senders as identities, and the settle its Inbox label implies.
 * Gmail never changes a message once sent, so a message already stored is skipped. `quiet`: a backfill or resync,
 * whose settles leave no clear in the log. `historyId`: the read's, so one older than the thread's last write is dropped.
 */
export async function writeGmailThread(ctx: MutationCtx, accountId: Id<"comma_accounts">, threadId: string, raw: readonly GmailMessageValue[], quiet: boolean,
  historyId?: string) {
  const account = await gmailAccount(ctx, accountId);
  const messages = raw.filter((message) => !message.labelIds.includes("DRAFT")).sort((a, b) => a.internalDate - b.internalDate);
  const scope = { platform: "gmail" as const, accountId };
  const conversationKey = gmail.conversationKey(threadId);
  const existing = await findByKey(ctx, scope, conversationKey);
  const held = existing?.gmail?.historyId;
  // Two syncs can read one thread and commit out of order; the older read's labels are stale, and its messages are held.
  if (held && historyId && BigInt(historyId) < BigInt(held)) return { written: 0, skipped: messages.length };
  if (!messages.length) {
    if (existing) await retractAbsent(ctx, scope, existing._id, await threadMessages(ctx, existing._id), new Set());
    return { written: 0, skipped: 0 };
  }
  const inInbox = messages.some((message) => message.labelIds.includes("INBOX"));
  // A reply is never bulk, so replying to a thread lifts it out.
  const bulk = messages.every((message) => message.bulk);
  const unread = messages.filter((message) => message.labelIds.includes("UNREAD")).length;
  const newest = historyId ?? held;
  // A refused archive stays on screen while the thread is still in the inbox; a settle or an archive in Gmail ends it.
  const archiveError = inInbox ? existing?.gmail?.archiveError : undefined;
  const fields = {
    platform: "gmail" as const, accountId, conversationKey, kind: gmail.kind(), isGroup: true, unlisted: true as const,
    gmail: { threadId, subject: messages[0]!.subject || "(no subject)", inInbox, bulk, ...(unread ? { unread } : {}), ...(archiveError ? { archiveError } : {}),
      ...(newest ? { historyId: newest } : {}) },
    // An email thread is named by its people at read time; the Mail list shows the subject beside them.
    displayName: messages[0]!.subject || "(no subject)", rawDisplayName: "",
    participants: participantsOf(account, messages), isSpam: messages.some((message) => message.labelIds.includes("SPAM")),
  };
  let conversationId: Id<"comma_conversations">;
  if (!existing) conversationId = await ctx.db.insert("comma_conversations", { ...fields, lastMessageAt: 0, updatedAt: Date.now() });
  else {
    conversationId = existing._id;
    const shown = (row: Pick<Doc<"comma_conversations">, "gmail" | "displayName" | "participants" | "isSpam" | "unlisted">) =>
      ({ gmail: row.gmail && { ...row.gmail, historyId: undefined }, displayName: row.displayName, participants: row.participants, isSpam: row.isSpam, unlisted: row.unlisted });
    if (!sameFields(shown(existing), shown(fields))) await ctx.db.patch(existing._id, { ...fields, updatedAt: Date.now() });
    // Most reads only move Gmail's bookmark, which no screen shows, so no device is told.
    else if (newest !== held) await patchUnseen(ctx, existing._id, { gmail: fields.gmail, updatedAt: Date.now() });
  }
  // One read of the thread serves both the held-message lookups and the retract scan. A new conversation holds nothing yet.
  const rows = existing ? await threadMessages(ctx, existing._id) : [];
  const byGuid = new Map(rows.filter((row) => row.platform === "gmail" && row.accountId === accountId).map((row) => [row.guid, row]));
  const written = await insertGmailMessages(ctx, account, conversationId, messages, { held: byGuid });
  const retracted = await retractAbsent(ctx, scope, conversationId, rows, new Set(messages.map((message) => message.id)));
  // Archived in Gmail is settled in Comma. Only a live archive the user made in Gmail counts as cleared today. A thread
  // whose inbox state Comma already holds is left alone, so the echo of Comma's own archive or unarchive does nothing.
  const prior = existing?.gmail?.inInbox;
  // Only a retract can clear a preview; a written message replaces one but never removes it. Only its presence counts here.
  const preview = existing?.lastMessage && !retracted ? existing.lastMessage : (await ctx.db.get(conversationId))?.lastMessage;
  if (preview) {
    if (!inInbox && (prior !== false || written > 0)) await settleConversation(ctx, conversationId, undefined, { by: "mailbox", quiet: quiet || prior !== true });
    else if (inInbox && prior === false && written === 0) await unsettleConversation(ctx, conversationId, { by: "mailbox", quiet });
  }
  return { written, skipped: messages.length - written };
}

/** Writes the messages the thread does not hold yet, each sender as an identity, and the replies they answer. Returns how many it wrote. */
export async function insertGmailMessages(ctx: MutationCtx, account: Doc<"comma_accounts">, conversationId: Id<"comma_conversations">,
  messages: readonly GmailMessageValue[], { clientKey, held }: { clientKey?: string; held?: ReadonlyMap<string, Doc<"comma_messages">> } = {}): Promise<number> {
  const scope = { platform: "gmail" as const, accountId: account._id };
  const real: Pick<Doc<"comma_messages">, "conversationId" | "guid" | "dateCreated" | "isFromMe" | "sender" | "mentionsMe">[] = [];
  for (const message of messages) {
    // A message the thread does not hold may sit in another conversation, so a miss still looks it up by id.
    const stored = held?.get(message.id) ?? await findMessage(ctx, scope, message.id);
    if (stored) {
      // A message stored before Comma kept Gmail's attachments or Reply-To gets them from any later full read.
      const patch: Partial<Doc<"comma_messages">> = {};
      if (message.attachments?.length && !stored.attachmentGuids.length) {
        patch.attachmentGuids = await writeGmailFiles(ctx, account._id, stored.conversationId, message);
      }
      if (message.replyTo?.length && stored.gmail && !stored.gmail.replyTo?.length) {
        patch.gmail = { ...stored.gmail, replyTo: message.replyTo };
      }
      if (Object.keys(patch).length) await ctx.db.patch(stored._id, patch);
      continue;
    }
    const attachmentGuids = await writeGmailFiles(ctx, account._id, conversationId, message);
    const row = {
      platform: "gmail" as const, accountId: account._id, conversationId, guid: message.id, dateCreated: message.internalDate,
      isFromMe: message.labelIds.includes("SENT") || isSelf(account, message.from.address),
      sender: message.from, text: message.text, ...message.model, mentions: [], mentionsMe: false, edited: false, retracted: false,
      isGroupEvent: false, attachmentGuids, sourceVersion: 0, ...(clientKey ? { clientKey } : {}),
      gmail: {
        from: message.from, to: message.to, cc: message.cc, bulk: message.bulk,
        ...(message.replyTo?.length ? { replyTo: message.replyTo } : {}),
        ...(message.html !== undefined ? { html: message.html, blockedImages: message.blockedImages ?? 0 } : {}),
      },
    };
    await ctx.db.insert("comma_messages", row);
    if (!row.isFromMe && !message.bulk) await upsertEmailSender(ctx, message.from);
    real.push(row);
  }
  if (real.length) await refreshLastMessage(ctx, conversationId);
  await logReplies(ctx, real);
  await resurfaceOnMessages(ctx, real);
  await schedulePersonSummaries(ctx, real);
  return real.length;
}

const threadMessages = (ctx: MutationCtx, conversationId: Id<"comma_conversations">) =>
  ctx.db.query("comma_messages").withIndex("by_conversation_date", (q) => q.eq("conversationId", conversationId)).collect();

/**
 * A full thread read is the whole thread. A message it no longer contains was deleted in Gmail, so the reader drops it.
 * A row with `clientKey` is a send Comma just landed; an older read must not retract it.
 */
async function retractAbsent(ctx: MutationCtx, scope: { platform: "gmail"; accountId: Id<"comma_accounts"> }, conversationId: Id<"comma_conversations">,
  rows: readonly Doc<"comma_messages">[], kept: ReadonlySet<string>): Promise<boolean> {
  let changed = false;
  for (const row of rows) {
    if (row.retracted || row.clientKey || kept.has(row.guid)) continue;
    await ctx.db.patch(row._id, { ...MODEL_TEXT_UNSET, retracted: true, text: "", mentions: [], dateRetracted: Date.now(), sourceVersion: Date.now() });
    changed = true;
  }
  if (!changed) return false;
  await refreshLastMessage(ctx, conversationId);
  const preview = (await ctx.db.get(conversationId))?.lastMessage;
  if (preview && (await findMessage(ctx, scope, preview.guid))?.retracted) await ctx.db.patch(conversationId, { lastMessage: undefined });
  return true;
}

export const forgetThread = internalMutation({
  args: { accountId: v.id("comma_accounts"), threadId: v.string() },
  returns: v.null(),
  handler: async (ctx, { accountId, threadId }) => {
    const scope = { platform: "gmail" as const, accountId };
    const existing = await findByKey(ctx, scope, gmail.conversationKey(threadId));
    if (existing) await retractAbsent(ctx, scope, existing._id, await threadMessages(ctx, existing._id), new Set());
    return null;
  },
});

export const ingestThread = internalMutation({
  args: { accountId: v.id("comma_accounts"), threadId: v.string(), messages: v.array(gmailMessageValue), quiet: v.boolean(), historyId: v.optional(v.string()) },
  returns: v.object({ written: v.number(), skipped: v.number() }),
  handler: async (ctx, { accountId, threadId, messages, quiet, historyId }) => await writeGmailThread(ctx, accountId, threadId, messages, quiet, historyId),
});

/**
 * Whether a thread Comma does not hold yet is worth keeping: anything in the inbox, and elsewhere only a thread where
 * the user wrote or a participant resolves to a person.
 */
export const worthKeeping = internalQuery({
  args: { accountId: v.id("comma_accounts"), threadId: v.string(), inInbox: v.boolean(), fromMe: v.boolean(), addresses: v.array(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { accountId, threadId, inInbox, fromMe, addresses }) => {
    if (inInbox || fromMe) return true;
    if (await findByKey(ctx, { platform: "gmail", accountId }, gmail.conversationKey(threadId))) return true;
    for (const address of addresses) if (await personForNormalized(ctx, address)) return true;
    return false;
  },
});

export const selfHandles = internalQuery({
  args: { accountId: v.id("comma_accounts") },
  returns: v.array(v.string()),
  handler: async (ctx, { accountId }) => (await gmailAccount(ctx, accountId)).selfHandles,
});

type RawThread = { id: string; historyId?: string; messages?: RawGmailMessage[] };

const threadUrl = (threadId: string, format: "metadata" | "full") => {
  const params = new URLSearchParams({ format });
  if (format === "metadata") for (const header of METADATA_HEADERS) params.append("metadataHeaders", header);
  return `${GMAIL_API}/threads/${encodeURIComponent(threadId)}?${params}`;
};

/**
 * Reads a thread and writes it. Headers come first; bodies are read only when some message is not bulk mail, so a
 * newsletter costs one small read. Returns the thread's newest change, or undefined when Gmail no longer has it.
 */
async function readThread(ctx: ActionCtx, token: string, accountId: Id<"comma_accounts">, threadId: string, quiet: boolean, self: readonly string[]): Promise<string | undefined> {
  let thread: RawThread;
  try {
    thread = await googleApi<RawThread>(threadUrl(threadId, "metadata"), { token });
  } catch (error) {
    if (error instanceof GoogleApiError && error.status === 404) {
      await ctx.runMutation(internal.comma.gmailSync.forgetThread, { accountId, threadId });
      return undefined;
    }
    throw error;
  }
  let messages = (thread.messages ?? []).map(parseGmailMessage);
  const fromMe = messages.some((message) => message.labelIds.includes("SENT") || self.includes(message.from.address));
  const keep = await ctx.runQuery(internal.comma.gmailSync.worthKeeping, {
    accountId, threadId, fromMe, inInbox: messages.some((message) => message.labelIds.includes("INBOX")),
    addresses: [...new Set(messages.flatMap((message) => [message.from, ...message.to, ...message.cc].map((address) => address.address)))],
  });
  if (!keep) return thread.historyId;
  if (fromMe || messages.some((message) => !message.bulk)) {
    thread = await googleApi<RawThread>(threadUrl(threadId, "full"), { token });
    messages = (thread.messages ?? []).map(parseGmailMessage);
  }
  await ctx.runMutation(internal.comma.gmailSync.ingestThread, { accountId, threadId, messages, quiet, historyId: thread.historyId });
  return thread.historyId;
}

// ---- History sync: what changed since the stored historyId. A push and the backstop both run it. ----

const HISTORY_KEY = "gmail:history";
const BACKFILL_KEY = "gmail:backfill";
const WATCH_KEY = "gmail:watch";
const UNREADABLE_KEY = "gmail:unreadable";
const HEARTBEAT_MS = 60_000;
/** Changes read before a sync saves its place. */
const HISTORY_PAGE = 25;
/** A sync starts no new page after this long and leaves the rest to the next one, so it ends before the next backstop and well inside Convex's action limit. */
const SYNC_BUDGET_MS = 4 * 60_000;

// ---- Threads that could not be read: noted here so none holds back the mail behind it, and read again later. ----

const RETRY_FIRST_MS = 5 * 60_000;
const RETRY_MOST_MS = 24 * 60 * 60_000;
type Unreadable = Record<string, { tries: number; retryAt: number; error: string }>;
const readResult = { read: v.array(v.string()), failed: v.array(v.object({ threadId: v.string(), error: v.string() })) };
type ReadResult = { read: string[]; failed: { threadId: string; error: string }[] };

const unreadableOf = (row: { cursor?: string } | null): Unreadable => row?.cursor ? JSON.parse(row.cursor) as Unreadable : {};

async function noteUnreadable(ctx: MutationCtx, accountId: Id<"comma_accounts">, { read, failed }: ReadResult): Promise<void> {
  const noted = unreadableOf(await syncRow(ctx, accountId, UNREADABLE_KEY));
  if (!failed.length && !read.some((threadId) => noted[threadId])) return;
  for (const threadId of read) delete noted[threadId];
  for (const { threadId, error } of failed) {
    const tries = (noted[threadId]?.tries ?? 0) + 1;
    noted[threadId] = { tries, retryAt: Date.now() + Math.min(RETRY_FIRST_MS * 2 ** (tries - 1), RETRY_MOST_MS), error };
  }
  await writeSync(ctx, accountId, UNREADABLE_KEY, { cursor: JSON.stringify(noted) });
}

export const saveUnreadable = internalMutation({
  args: { accountId: v.id("comma_accounts"), ...readResult },
  returns: v.null(),
  handler: async (ctx, { accountId, read, failed }) => {
    await noteUnreadable(ctx, accountId, { read, failed });
    return null;
  },
});

export const dueUnreadable = internalQuery({
  args: { accountId: v.id("comma_accounts"), now: v.number() },
  returns: v.array(v.string()),
  handler: async (ctx, { accountId, now }) => Object.entries(unreadableOf(await syncRow(ctx, accountId, UNREADABLE_KEY)))
    .flatMap(([threadId, { retryAt }]) => retryAt <= now ? [threadId] : []).slice(0, HISTORY_PAGE),
});

/**
 * Reads each thread and names the ones it could not. A rate limit or a refused token is about the mailbox, not the
 * thread, so it ends the read. `through` gets each thread's newest change its read covered.
 */
async function readThreads(ctx: ActionCtx, token: string, accountId: Id<"comma_accounts">, threadIds: Iterable<string>, quiet: boolean, self: readonly string[],
  through?: Map<string, bigint>): Promise<ReadResult> {
  const result: ReadResult = { read: [], failed: [] };
  for (const threadId of threadIds) {
    try {
      const newest = await readThread(ctx, token, accountId, threadId, quiet, self);
      if (newest) through?.set(threadId, BigInt(newest));
      result.read.push(threadId);
    } catch (error) {
      if (error instanceof GoogleApiError && (error.rateLimited || error.status === 401)) throw error;
      console.error(`gmail: thread ${threadId} could not be read, it is noted and tried again later`, error);
      result.failed.push({ threadId, error: String(error).slice(0, 200) });
    }
  }
  return result;
}

export const historyCursor = internalQuery({
  args: { accountId: v.id("comma_accounts") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { accountId }) => (await syncRow(ctx, accountId, HISTORY_KEY))?.cursor ?? null,
});

/**
 * Moves the cursor forward only: two syncs racing never move it back, and each goes on from the furthest, which this
 * returns. The threads the page could not read are noted in the same write, so the cursor never passes one silently.
 * A sync is the mailbox's heartbeat.
 */
export const saveHistory = internalMutation({
  args: { accountId: v.id("comma_accounts"), historyId: v.string(), ...readResult },
  returns: v.string(),
  handler: async (ctx, { accountId, historyId, read, failed }) => {
    const current = (await syncRow(ctx, accountId, HISTORY_KEY))?.cursor;
    const furthest = !current || BigInt(historyId) > BigInt(current) ? historyId : current;
    if (furthest !== current) await writeSync(ctx, accountId, HISTORY_KEY, { cursor: furthest, lastEventAt: Date.now() });
    if (read.length || failed.length) await noteUnreadable(ctx, accountId, { read, failed });
    const key = accountStatusKey("gmail", accountId);
    const status = await ctx.db.query("comma_bridge_state").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (status && "connected" in status && status.connected && Date.now() - status.lastSeenAt < HEARTBEAT_MS) return furthest;
    await publishExecutorStatus(ctx, { key, connected: true, lastSeenAt: Date.now(), capabilities: { executor: "gmail" } });
    return furthest;
  },
});

type HistoryPage = {
  history?: { id: string; messages?: { threadId: string }[]; messagesAdded?: { message: { threadId: string } }[];
    labelsAdded?: { message: { threadId: string } }[]; labelsRemoved?: { message: { threadId: string } }[] }[];
  nextPageToken?: string;
  historyId?: string;
};

/**
 * Reads whole every thread history.list names since the cursor, a page at a time, and saves its place after each page.
 * A cleanup in Gmail can change thousands of threads at once, so a sync that runs out of time or meets a rate limit
 * leaves the rest to the next one. A cursor Gmail forgot (404) resyncs the inbox.
 */
export async function syncMailbox(ctx: ActionCtx, accountId: Id<"comma_accounts">, budgetMs = SYNC_BUDGET_MS): Promise<void> {
  const stopAt = Date.now() + budgetMs;
  const token = await gmailToken(ctx, accountId);
  let cursor = await ctx.runQuery(internal.comma.gmailSync.historyCursor, { accountId });
  if (!token || !cursor) return;
  const self = await ctx.runQuery(internal.comma.gmailSync.selfHandles, { accountId });
  /** A cleanup changes a thread several times over; one read covers every change up to the thread's own historyId. */
  const through = new Map<string, bigint>();
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({ startHistoryId: cursor, maxResults: String(HISTORY_PAGE), ...(pageToken ? { pageToken } : {}) });
    for (const type of ["messageAdded", "messageDeleted", "labelAdded", "labelRemoved"]) params.append("historyTypes", type);
    let page: HistoryPage;
    try {
      page = await googleApi<HistoryPage>(`${GMAIL_API}/history?${params}`, { token });
    } catch (error) {
      if (!(error instanceof GoogleApiError && error.status === 404)) throw error;
      await ctx.runAction(internal.comma.gmailSync.startBackfill, { accountId, resync: true });
      return;
    }
    const entries = page.history ?? [];
    const threads = new Set(entries.flatMap((entry) => [...(entry.messages ?? []), ...(entry.messagesAdded ?? []).map((added) => added.message),
      ...(entry.labelsAdded ?? []).map((added) => added.message), ...(entry.labelsRemoved ?? []).map((removed) => removed.message)]
      .flatMap(({ threadId }) => (through.get(threadId) ?? 0n) >= BigInt(entry.id) ? [] : [threadId])));
    const result = await readThreads(ctx, token, accountId, threads, false, self, through);
    // A page's own historyId is the mailbox's newest, so only the last page may save it. An earlier page saves its last change.
    const reached: string | undefined = page.nextPageToken ? entries[entries.length - 1]?.id : page.historyId ?? cursor;
    if (reached) cursor = await ctx.runMutation(internal.comma.gmailSync.saveHistory, { accountId, historyId: reached, ...result });
    if (!page.nextPageToken) {
      const due = await ctx.runQuery(internal.comma.gmailSync.dueUnreadable, { accountId, now: Date.now() });
      if (due.length) await ctx.runMutation(internal.comma.gmailSync.saveUnreadable, { accountId, ...await readThreads(ctx, token, accountId, due, false, self) });
      return;
    }
    // A page of changes Comma doesn't follow has no change to go on from, only Gmail's token.
    pageToken = reached ? undefined : page.nextPageToken;
  } while (Date.now() < stopAt);
}

export const sync = internalAction({
  args: { accountId: v.id("comma_accounts") },
  returns: v.null(),
  handler: async (ctx, { accountId }) => {
    await syncMailbox(ctx, accountId);
    return null;
  },
});

// ---- Backfill: the inbox, then 90 days of threads with people, one page per step, its state in comma_sync_state. ----

const BACKFILL_DAYS = 90;
const PAGE_SIZE = 25;
const STEP_MS = 1_000;
const STEP_QUERY = {
  inbox: "in:inbox",
  recent: `newer_than:${BACKFILL_DAYS}d -in:inbox -in:spam -in:trash -in:chats -in:drafts`,
} as const;
/** `left` re-reads the threads Comma shows in the inbox that Gmail's no longer lists: archived, trashed or marked spam unseen. */
type Step = keyof typeof STEP_QUERY | "left";
const step = v.union(v.literal("inbox"), v.literal("recent"), v.literal("left"));
/** `failures`: the current page's failures in a row. `rateLimits`: consecutive rate limits on the current page. `left`: remaining departed inbox thread ids. */
export type GmailBackfillState = { run: string; steps: Step[]; pageToken?: string; left?: string[]; failures?: number; rateLimits?: number };
/** A page is read this many times in a row. The last passes over the threads that still can't be read, or stops the backfill when Gmail won't list the page. */
const PAGE_TRIES = 5;
const BACKFILL_RATE_LIMITS = 20;

const connectedGmail = async (ctx: Pick<QueryCtx, "db">) => (await ctx.db.query("comma_accounts")
  .withIndex("by_platform_externalId", (q) => q.eq("platform", "gmail")).collect()).filter((account) => account.credentials !== undefined);

export const backfillState = internalQuery({
  args: { accountId: v.id("comma_accounts") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { accountId }) => (await syncRow(ctx, accountId, BACKFILL_KEY))?.cursor ?? null,
});

/** Whether Gmail can still list what changed since the cursor; it forgets after a week or more. */
async function remembers(token: string, cursor: string): Promise<boolean> {
  try {
    await googleApi(`${GMAIL_API}/history?${new URLSearchParams({ startHistoryId: cursor, maxResults: "1" })}`, { token });
    return true;
  } catch (error) {
    if (error instanceof GoogleApiError && error.status === 404) return false;
    throw error;
  }
}

/**
 * Starts a backfill (the inbox, then 90 days) or a resync (the inbox only). Connecting Gmail and a forgotten history
 * cursor call this. A mailbox that reconnects keeps its cursor while Gmail remembers it, so the next sync reads all that
 * changed meanwhile. Otherwise the cursor moves to the mailbox's current historyId, and `left` finds what the inbox lost.
 */
export const startBackfill = internalAction({
  args: { accountId: v.id("comma_accounts"), resync: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { accountId, resync }) => {
    const token = await gmailToken(ctx, accountId);
    if (!token) return null;
    const cursor = await ctx.runQuery(internal.comma.gmailSync.historyCursor, { accountId });
    const kept = !resync && cursor && await remembers(token, cursor) ? cursor : undefined;
    const historyId = kept ?? (await googleApi<{ historyId: string }>(`${GMAIL_API}/profile`, { token })).historyId;
    const steps: Step[] = resync ? ["inbox"] : ["inbox", "recent"];
    await ctx.runMutation(internal.comma.gmailSync.beginBackfill, { accountId, historyId, steps: cursor && !kept ? [...steps, "left"] : steps });
    return null;
  },
});

export const beginBackfill = internalMutation({
  args: { accountId: v.id("comma_accounts"), historyId: v.string(), steps: v.array(step) },
  returns: v.null(),
  handler: async (ctx, { accountId, historyId, steps }) => {
    const state: GmailBackfillState = { run: String(Date.now()), steps };
    await writeSync(ctx, accountId, HISTORY_KEY, { cursor: historyId });
    await writeSync(ctx, accountId, BACKFILL_KEY, { cursor: JSON.stringify(state) });
    await ctx.scheduler.runAfter(0, internal.comma.gmailSync.backfill, { accountId, run: state.run });
    return null;
  },
});

export const saveBackfill = internalMutation({
  args: { accountId: v.id("comma_accounts"), run: v.string(), state: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { accountId, run, state }) => {
    const current = (await syncRow(ctx, accountId, BACKFILL_KEY))?.cursor;
    if (!current || (JSON.parse(current) as GmailBackfillState).run !== run) return false;
    await writeSync(ctx, accountId, BACKFILL_KEY, { cursor: state });
    return true;
  },
});

const INBOX_PAGE = 500;

export const inboxThreads = internalQuery({
  args: { accountId: v.id("comma_accounts"), cursor: v.union(v.string(), v.null()) },
  returns: v.object({ threadIds: v.array(v.string()), cursor: v.string(), done: v.boolean() }),
  handler: async (ctx, { accountId, cursor }) => {
    const page = await ctx.db.query("comma_conversations")
      .withIndex("by_gmailInbox_lastMessageAt", (q) => q.eq("gmail.inInbox", true))
      .paginate({ numItems: INBOX_PAGE, cursor });
    return {
      threadIds: page.page.flatMap((row) => row.accountId === accountId && row.gmail ? [row.gmail.threadId] : []),
      cursor: page.continueCursor,
      done: page.isDone,
    };
  },
});

type ThreadList = { threads?: { id: string }[]; nextPageToken?: string };
const threadList = (token: string, q: string, maxResults: number, pageToken?: string) =>
  googleApi<ThreadList>(`${GMAIL_API}/threads?${new URLSearchParams({ q, maxResults: String(maxResults), ...(pageToken ? { pageToken } : {}) })}`, { token });

/** The threads Comma shows in the inbox and Gmail's inbox no longer lists. */
async function leftInbox(ctx: ActionCtx, token: string, accountId: Id<"comma_accounts">): Promise<string[]> {
  const listed = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = await threadList(token, STEP_QUERY.inbox, 500, pageToken);
    for (const thread of page.threads ?? []) listed.add(thread.id);
    pageToken = page.nextPageToken;
  } while (pageToken);
  const departed: string[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page: { threadIds: string[]; cursor: string; done: boolean } = await ctx.runQuery(internal.comma.gmailSync.inboxThreads, { accountId, cursor });
    for (const threadId of page.threadIds) {
      if (!listed.has(threadId)) departed.push(threadId);
    }
    if (page.done) break;
    cursor = page.cursor;
  }
  return departed;
}

/**
 * Reads one page of threads, writes each quietly, saves where it got to, and schedules the next. A rate limit waits;
 * any other error retries the page, since re-reading it is safe, up to PAGE_TRIES in a row.
 */
export const backfill = internalAction({
  args: { accountId: v.id("comma_accounts"), run: v.string() },
  returns: v.null(),
  handler: async (ctx, { accountId, run }) => {
    const stored = await ctx.runQuery(internal.comma.gmailSync.backfillState, { accountId });
    const state = stored ? (JSON.parse(stored) as GmailBackfillState) : null;
    const step = state?.steps[0];
    if (!state || state.run !== run || !step) return null;
    const token = await gmailToken(ctx, accountId);
    if (!token) return null;
    let next: GmailBackfillState;
    let delay = STEP_MS;
    let leftPool: string[] | undefined = step === "left" ? state.left : undefined;
    try {
      let threadIds: string[];
      let nextPageToken: string | undefined;
      let remainingLeft: string[] | undefined;
      if (step === "left") {
        leftPool ??= await leftInbox(ctx, token, accountId);
        threadIds = leftPool.slice(0, PAGE_SIZE);
        remainingLeft = leftPool.slice(PAGE_SIZE);
      } else {
        const page = await threadList(token, STEP_QUERY[step], PAGE_SIZE, state.pageToken);
        threadIds = (page.threads ?? []).map((thread) => thread.id);
        nextPageToken = page.nextPageToken;
      }
      const self = await ctx.runQuery(internal.comma.gmailSync.selfHandles, { accountId });
      if ((state.failures ?? 0) + 1 < PAGE_TRIES) for (const threadId of threadIds) await readThread(ctx, token, accountId, threadId, true, self);
      else await ctx.runMutation(internal.comma.gmailSync.saveUnreadable, { accountId, ...await readThreads(ctx, token, accountId, threadIds, true, self) });
      if (step === "left") {
        next = remainingLeft?.length ? { run, steps: state.steps, left: remainingLeft } : { run, steps: state.steps.slice(1) };
      } else {
        next = nextPageToken ? { run, steps: state.steps, pageToken: nextPageToken } : { run, steps: state.steps.slice(1) };
      }
    } catch (error) {
      const carried = step === "left" && leftPool ? { left: leftPool } : {};
      if (error instanceof GoogleApiError && error.rateLimited) {
        const rateLimits = (state.rateLimits ?? 0) + 1;
        if (rateLimits >= BACKFILL_RATE_LIMITS) throw error;
        next = { ...state, ...carried, rateLimits };
        delay = 30_000;
      } else {
        const failures = (state.failures ?? 0) + 1;
        if (failures >= PAGE_TRIES) throw error;
        console.warn(`gmail backfill: page failed (${failures}/${PAGE_TRIES}), retrying`, error);
        next = { ...state, ...carried, failures };
        delay = 30_000 * failures;
      }
    }
    if (!(await ctx.runMutation(internal.comma.gmailSync.saveBackfill, { accountId, run, state: JSON.stringify(next) }))) return null;
    if (next.steps.length) await ctx.scheduler.runAfter(delay, internal.comma.gmailSync.backfill, { accountId, run });
    return null;
  },
});

// ---- Files backfill: every held thread re-read in full, so messages stored before attachments get theirs. ----

const FILES_PAGE = 25;

export const heldThreads = internalQuery({
  args: { accountId: v.id("comma_accounts"), cursor: v.union(v.string(), v.null()) },
  returns: v.object({ threadIds: v.array(v.string()), cursor: v.string(), done: v.boolean() }),
  handler: async (ctx, { accountId, cursor }) => {
    const page = await ctx.db.query("comma_conversations")
      .withIndex("by_platform_account_key", (q) => q.eq("platform", "gmail").eq("accountId", accountId))
      .paginate({ numItems: FILES_PAGE, cursor });
    return { threadIds: page.page.flatMap((row) => row.gmail ? [row.gmail.threadId] : []), cursor: page.continueCursor, done: page.isDone };
  },
});

/**
 * Not run on deploy. Start it once for every connected mailbox with
 * `CONVEX_DEPLOYMENT=dev:<comma-deployment> bunx convex run comma/gmailSync:startFilesBackfill '{}'`.
 * Re-reading a thread writes nothing it already holds, so a second run only costs reads.
 */
export const startFilesBackfill = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    for (const accountId of await ctx.runQuery(internal.comma.gmailSync.mailboxes, {})) {
      await ctx.scheduler.runAfter(0, internal.comma.gmailSync.filesBackfill, { accountId, cursor: null });
    }
    return null;
  },
});

/** One page of held threads per step. A rate limit retries the same page 30 seconds on, up to BACKFILL_RATE_LIMITS times; any other error stops the run, with its error in the logs. */
export const filesBackfill = internalAction({
  args: { accountId: v.id("comma_accounts"), cursor: v.union(v.string(), v.null()), rateLimits: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { accountId, cursor, rateLimits = 0 }) => {
    const token = await gmailToken(ctx, accountId);
    if (!token) return null;
    const page = await ctx.runQuery(internal.comma.gmailSync.heldThreads, { accountId, cursor });
    const self = await ctx.runQuery(internal.comma.gmailSync.selfHandles, { accountId });
    try {
      for (const threadId of page.threadIds) await readThread(ctx, token, accountId, threadId, true, self);
    } catch (error) {
      if (!(error instanceof GoogleApiError && error.rateLimited) || rateLimits + 1 >= BACKFILL_RATE_LIMITS) throw error;
      await ctx.scheduler.runAfter(30_000, internal.comma.gmailSync.filesBackfill, { accountId, cursor, rateLimits: rateLimits + 1 });
      return null;
    }
    if (!page.done) await ctx.scheduler.runAfter(STEP_MS, internal.comma.gmailSync.filesBackfill, { accountId, cursor: page.cursor });
    return null;
  },
});

// ---- Push watch and backstop. users.watch lapses after 7 days; the daily cron renews it. ----

/** Every connected mailbox, for the crons. */
export const mailboxes = internalQuery({
  args: {},
  returns: v.array(v.id("comma_accounts")),
  handler: async (ctx) => (await connectedGmail(ctx)).map((account) => account._id),
});

export const saveWatch = internalMutation({
  args: { accountId: v.id("comma_accounts"), expiration: v.string() },
  returns: v.null(),
  handler: async (ctx, { accountId, expiration }) => {
    await writeSync(ctx, accountId, WATCH_KEY, { cursor: expiration, lastReconcileAt: Date.now() });
    return null;
  },
});

/** Asks Gmail to push the mailbox's changes to its app's Pub/Sub topic. Without one, the backstop alone reads mail. */
export async function watchMailbox(ctx: ActionCtx, accountId: Id<"comma_accounts">): Promise<void> {
  const account = await ctx.runQuery(internal.comma.googleAuth.accountCredentials, { accountId });
  const topicName = account ? pushTopic(account.app) : undefined;
  const token = topicName ? await gmailToken(ctx, accountId) : null;
  if (!topicName || !token) return;
  const watch = await googleApi<{ historyId: string; expiration: string }>(`${GMAIL_API}/watch`, { token, json: { topicName } });
  await ctx.runMutation(internal.comma.gmailSync.saveWatch, { accountId, expiration: watch.expiration });
}

export const watch = internalAction({
  args: { accountId: v.id("comma_accounts") },
  returns: v.null(),
  handler: async (ctx, { accountId }) => {
    await watchMailbox(ctx, accountId);
    return null;
  },
});

/** Runs `work` for every connected mailbox. One mailbox failing does not keep the others from their turn. */
async function eachMailbox(ctx: ActionCtx, work: (ctx: ActionCtx, accountId: Id<"comma_accounts">, count: number) => Promise<void>): Promise<void> {
  const failures: unknown[] = [];
  const ids = await ctx.runQuery(internal.comma.gmailSync.mailboxes, {});
  for (const accountId of ids) {
    await work(ctx, accountId, ids.length).catch((error: unknown) => failures.push(error));
  }
  if (failures.length) throw new AggregateError(failures, `${failures.length} mailbox(es) failed, first: ${String(failures[0])}`);
}

/** The daily cron: renews every mailbox's watch, days before it lapses. */
export const renewWatches = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await eachMailbox(ctx, (c, accountId) => watchMailbox(c, accountId));
    return null;
  },
});

/** The 5-minute cron: whatever a push missed lands within 5 minutes, splitting the budget across mailboxes. */
export const backstop = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await eachMailbox(ctx, (c, accountId, count) => syncMailbox(c, accountId, Math.max(30_000, Math.floor(SYNC_BUDGET_MS / Math.max(1, count)))));
    return null;
  },
});
