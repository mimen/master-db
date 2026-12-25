import { v, type Infer } from "convex/values";

import { accountStatusKey } from "../../apps/imsg/shared/executors";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import { sameFields } from "../_lib/sameFields";
import { sleep } from "../_lib/sleep";
import { recomputePersonAggregates } from "../identity/internal";
import { gmailMessageValue } from "../schema/comma/validators";

import { isSelf } from "./accounts";
import { publishExecutorStatus } from "./bridgeState";
import { internalMutation, patchUnseen } from "./changeLog";
import { gmail } from "./conversationIdentity";
import { findByKey, findMessage } from "./conversationLookup";
import { GMAIL_API, googleApi, GoogleApiError } from "./gmailApi";
import { gmailAttachmentGuid, writeGmailFiles } from "./gmailFiles";
import { METADATA_HEADERS, parseGmailMessage, type EmailAddress, type RawGmailMessage } from "./gmailMessage";
import { gmailToken, pushTopic } from "./googleAuth";
import { resurfaceOnMessages } from "./later";
import { MODEL_TEXT_UNSET } from "./messageShape";
import { refreshLastMessage } from "./pendingSends";
import { personForNormalized } from "./personLookup";
import { schedulePersonSummaries } from "./personSummaries";
import { rateLimitWait } from "./rateLimitWait";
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
 * `headersOnly`: the messages were read without bodies, so when one to store has a body, nothing is written and the
 * answer asks for a full read.
 */
export async function writeGmailThread(ctx: MutationCtx, accountId: Id<"comma_accounts">, threadId: string, raw: readonly GmailMessageValue[], quiet: boolean,
  historyId?: string, headersOnly = false): Promise<{ written: number; skipped: number; needsBodies?: boolean }> {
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
  // One read of the thread serves both the held-message lookups and the retract scan. A new conversation holds nothing yet.
  const rows = existing ? await threadMessages(ctx, existing._id) : [];
  const byGuid = new Map(rows.filter((row) => row.platform === "gmail" && row.accountId === accountId).map((row) => [row.guid, row]));
  // Bulk mail is stored from its headers alone, so it needs its body once Gmail stops calling it bulk.
  const lacksBody = (message: GmailMessageValue) => {
    const stored = byGuid.get(message.id);
    return !message.bulk && (!stored || (stored.gmail?.bulk === true && !stored.retracted));
  };
  if (headersOnly && messages.some(lacksBody)) return { written: 0, skipped: 0, needsBodies: true };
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
  let filled = false;
  for (const message of messages) {
    // A message the thread does not hold may sit in another conversation, so a miss still looks it up by id.
    const stored = held?.get(message.id) ?? await findMessage(ctx, scope, message.id);
    if (stored) {
      // A message stored before Comma kept Gmail's attachments or Reply-To gets them from any later full read.
      const patch: Partial<Doc<"comma_messages">> = {};
      if (!stored.attachmentGuids.length) {
        if (message.attachments?.length) patch.attachmentGuids = await writeGmailFiles(ctx, account._id, stored.conversationId, message);
      } else {
        // A file whose download failed for good gets another try. Only the parts the message lists, so none shows twice.
        const listed = message.attachments?.filter((file) => stored.attachmentGuids.includes(gmailAttachmentGuid(message.id, file.partId)));
        if (listed?.length) await writeGmailFiles(ctx, account._id, stored.conversationId, { ...message, attachments: listed });
      }
      if (message.replyTo?.length && stored.gmail && !stored.gmail.replyTo?.length) {
        patch.gmail = { ...stored.gmail, replyTo: message.replyTo };
      }
      // Stored from its headers while it was bulk mail, which it no longer is.
      if (stored.gmail?.bulk && !message.bulk && !stored.retracted) {
        Object.assign(patch, {
          text: message.text, ...message.model,
          gmail: { ...stored.gmail, ...patch.gmail, bulk: false, ...(message.html !== undefined ? { html: message.html, blockedImages: message.blockedImages ?? 0 } : {}) },
        });
        filled = true;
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
  if (real.length || filled) await refreshLastMessage(ctx, conversationId);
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
  args: { accountId: v.id("comma_accounts"), threadId: v.string(), messages: v.array(gmailMessageValue), quiet: v.boolean(), historyId: v.optional(v.string()),
    headersOnly: v.optional(v.boolean()) },
  returns: v.object({ written: v.number(), skipped: v.number(), needsBodies: v.optional(v.boolean()) }),
  handler: async (ctx, { accountId, threadId, messages, quiet, historyId, headersOnly }) =>
    await writeGmailThread(ctx, accountId, threadId, messages, quiet, historyId, headersOnly),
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

/** What Google charges for a call, out of the 6,000 units a user may spend each minute. */
const COST = { history: 2, list: 10, metadata: 40, full: 120 } as const;
/** A sync leaves Google's last quarter alone, so a reply or an archive still goes through while it works. */
const SYNC_UNITS_A_MINUTE = 4_500;
/** A backfill gets what the sync leaves, less a little for replies: it is in no hurry, and new mail is. */
const BACKFILL_UNITS_A_MINUTE = 1_200;

/** Paces one sync's calls: at once, until its share of the minute is spent. */
class Quota {
  private since = Date.now();
  private used = 0;

  async take(units: number): Promise<void> {
    if (Date.now() - this.since < 60_000 && this.used + units > SYNC_UNITS_A_MINUTE) await this.nextMinute();
    if (Date.now() - this.since >= 60_000) [this.since, this.used] = [Date.now(), 0];
    this.used += units;
  }

  /** Always moves on a minute, so a limit that outlasts several waits is asked about once in each. */
  async nextMinute(): Promise<void> {
    await sleep(Math.max(0, this.since + 60_000 - Date.now()));
    [this.since, this.used] = [Date.now(), 0];
  }
}

/** Paces one backfill page: its calls are spread evenly, so none of them crowds a minute the sync is working in. */
class EvenPace {
  private readonly started = Date.now();
  private spent = 0;

  async take(units: number): Promise<void> {
    await sleep(this.owedMs());
    this.spent += units;
  }

  /** How long until what this page spent is paid for. The next page starts its own count, so it waits this long. */
  owedMs(): number {
    return Math.max(0, this.started + this.spent / BACKFILL_UNITS_A_MINUTE * 60_000 - Date.now());
  }
}

/** `bodies`: read them even when Comma holds every message, which the files backfill needs. */
type ReadOptions = { quota?: Pick<Quota, "take">; bodies?: boolean };

/**
 * Reads a thread and writes it. Headers come first. Bodies cost three times as much, and are read only when Comma has
 * a message to store that isn't bulk mail, so a newsletter or a moved label costs one small read. Returns the thread's
 * newest change, or undefined when Gmail no longer has it.
 */
async function readThread(ctx: ActionCtx, token: string, accountId: Id<"comma_accounts">, threadId: string, quiet: boolean, self: readonly string[],
  { quota, bodies = false }: ReadOptions = {}): Promise<string | undefined> {
  const read = async (format: "metadata" | "full") => {
    await quota?.take(COST[format]);
    return await googleApi<RawThread>(threadUrl(threadId, format), { token });
  };
  let thread: RawThread;
  try {
    thread = await read("metadata");
  } catch (error) {
    if (error instanceof GoogleApiError && error.status === 404) {
      await ctx.runMutation(internal.comma.gmailSync.forgetThread, { accountId, threadId });
      return undefined;
    }
    throw error;
  }
  let messages = (thread.messages ?? []).map((raw) => parseGmailMessage(raw));
  const fromMe = messages.some((message) => message.labelIds.includes("SENT") || self.includes(message.from.address));
  const keep = await ctx.runQuery(internal.comma.gmailSync.worthKeeping, {
    accountId, threadId, fromMe, inInbox: messages.some((message) => message.labelIds.includes("INBOX")),
    addresses: [...new Set(messages.flatMap((message) => [message.from, ...message.to, ...message.cc].map((address) => address.address)))],
  });
  if (!keep) return thread.historyId;
  if (!bodies) {
    const { needsBodies } = await ctx.runMutation(internal.comma.gmailSync.ingestThread, { accountId, threadId, messages, quiet, historyId: thread.historyId, headersOnly: true });
    if (!needsBodies) return thread.historyId;
  }
  if (fromMe || messages.some((message) => !message.bulk)) {
    thread = await read("full");
    messages = (thread.messages ?? []).map((raw) => parseGmailMessage(raw));
  }
  await ctx.runMutation(internal.comma.gmailSync.ingestThread, { accountId, threadId, messages, quiet, historyId: thread.historyId });
  return thread.historyId;
}

// ---- History sync: what changed since the stored historyId. A push and the backstop both run it. ----

const HISTORY_KEY = "gmail:history";
const BACKFILL_KEY = "gmail:backfill";
const WATCH_KEY = "gmail:watch";
const UNREADABLE_KEY = "gmail:unreadable";
const SYNCING_KEY = "gmail:syncing";
const HEARTBEAT_MS = 60_000;
/** Changes read before a sync saves its place. */
const HISTORY_PAGE = 25;
/** A sync starts no new page after this long and leaves the rest to the next one, so it ends before the next backstop and well inside Convex's action limit. */
const SYNC_BUDGET_MS = 4 * 60_000;
/** A sync that died frees its mailbox after this. A live one ends within a minute's wait of its budget. */
const SYNCING_MS = SYNC_BUDGET_MS + 3 * 60_000;
/** The newest inbox threads a sync looks at before each page of a backlog. */
const NEWEST = 25;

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
    // Changes to a thread before its next try is due fail with it, and aren't tries of their own.
    if ((noted[threadId]?.retryAt ?? 0) > Date.now()) continue;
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
  { through, quota }: { through?: Map<string, bigint>; quota?: Pick<Quota, "take"> } = {}): Promise<ReadResult> {
  const result: ReadResult = { read: [], failed: [] };
  for (const threadId of threadIds) {
    try {
      const newest = await readThread(ctx, token, accountId, threadId, quiet, self, { quota });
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

const threadsOf = (entry: NonNullable<HistoryPage["history"]>[number]) => [...new Set([...(entry.messages ?? []),
  ...[...(entry.messagesAdded ?? []), ...(entry.labelsAdded ?? []), ...(entry.labelsRemoved ?? [])].map((change) => change.message)].map((message) => message.threadId))];

/** The historyId Comma last read each of these threads at; a thread it doesn't hold is left out. */
export const heldThreadHistory = internalQuery({
  args: { accountId: v.id("comma_accounts"), threadIds: v.array(v.string()) },
  returns: v.record(v.string(), v.string()),
  handler: async (ctx, { accountId, threadIds }) => {
    const rows = await Promise.all(threadIds.map((threadId) => findByKey(ctx, { platform: "gmail", accountId }, gmail.conversationKey(threadId))));
    return Object.fromEntries(rows.flatMap((row) => row?.gmail?.historyId ? [[row.gmail.threadId, row.gmail.historyId]] : []));
  },
});

type SyncRun = { ctx: ActionCtx; accountId: Id<"comma_accounts">; self: readonly string[]; quota: Quota;
  /** A cleanup changes a thread several times over; one read covers every change up to the thread's own historyId, in this run or an earlier one. */
  through: Map<string, bigint> };

/** The inbox's newest threads that changed since Comma read them, so mail that arrives behind a long backlog doesn't wait for it. */
async function readNewest({ ctx, accountId, self, quota, through }: SyncRun, token: string): Promise<void> {
  await quota.take(COST.list);
  const params = new URLSearchParams({ q: STEP_QUERY.inbox, maxResults: String(NEWEST) });
  const { threads = [] } = await googleApi<{ threads?: { id: string; historyId?: string }[] }>(`${GMAIL_API}/threads?${params}`, { token });
  const held = await ctx.runQuery(internal.comma.gmailSync.heldThreadHistory, { accountId, threadIds: threads.map((thread) => thread.id) });
  const changed = threads.filter(({ id, historyId }) => !held[id] || !historyId || BigInt(historyId) > BigInt(held[id]));
  if (!changed.length) return;
  const result = await readThreads(ctx, token, accountId, changed.map((thread) => thread.id), false, self, { through, quota });
  await ctx.runMutation(internal.comma.gmailSync.saveUnreadable, { accountId, ...result });
}

async function readDue({ ctx, accountId, self, quota }: SyncRun, token: string): Promise<void> {
  const due = await ctx.runQuery(internal.comma.gmailSync.dueUnreadable, { accountId, now: Date.now() });
  if (due.length) await ctx.runMutation(internal.comma.gmailSync.saveUnreadable, { accountId, ...await readThreads(ctx, token, accountId, due, false, self, { quota }) });
}

/**
 * Reads the threads history.list names since the cursor, oldest change first, and saves its place as it goes: after
 * each page, and partway through one when it has to stop. A cleanup in Gmail can change thousands of threads at once,
 * so with more than a page waiting, the newest inbox mail is read before every page. Returns whether changes are left.
 */
async function followHistory(ctx: ActionCtx, accountId: Id<"comma_accounts">, stopAt: number): Promise<boolean> {
  const run: SyncRun = { ctx, accountId, self: await ctx.runQuery(internal.comma.gmailSync.selfHandles, { accountId }), quota: new Quota(), through: new Map() };
  let cursor = await ctx.runQuery(internal.comma.gmailSync.historyCursor, { accountId });
  let pageToken: string | undefined;
  let behind = false;
  while (cursor) {
    // Asked for each time round: a long run outlasts the token it began with.
    const token = await gmailToken(ctx, accountId);
    if (!token) return false;
    try {
      if (behind) await readNewest(run, token);
      await run.quota.take(COST.history);
      const params: URLSearchParams = new URLSearchParams({ startHistoryId: cursor, maxResults: String(HISTORY_PAGE), ...(pageToken ? { pageToken } : {}) });
      for (const type of ["messageAdded", "messageDeleted", "labelAdded", "labelRemoved"]) params.append("historyTypes", type);
      const page: HistoryPage | null = await googleApi<HistoryPage>(`${GMAIL_API}/history?${params}`, { token }).catch((error: unknown) => {
        if (error instanceof GoogleApiError && error.status === 404) return null;
        throw error;
      });
      if (!page) {
        await ctx.runAction(internal.comma.gmailSync.startBackfill, { accountId, resync: true });
        return false;
      }
      if (page.nextPageToken && !behind) {
        behind = true;
        await readNewest(run, token);
        await readDue(run, token);
      }
      const { reached, stopped, ...result } = await readChanges(run, token, page.history ?? [], stopAt);
      const all = stopped === undefined;
      // A page's own historyId is the mailbox's newest, so only the last page may save it. An earlier page saves its last change.
      const historyId = all && !page.nextPageToken ? page.historyId ?? cursor : reached;
      if (historyId) cursor = await ctx.runMutation(internal.comma.gmailSync.saveHistory, { accountId, historyId, ...result });
      // A page of changes Comma doesn't follow has no change to go on from, only Gmail's token.
      pageToken = historyId ? undefined : all ? page.nextPageToken : pageToken;
      if (stopped !== undefined && stopped !== "time") throw stopped;
      if (all && !page.nextPageToken) {
        await readDue(run, token);
        return false;
      }
    } catch (error) {
      if (!(error instanceof GoogleApiError && error.rateLimited)) throw error;
      if (Date.now() + 60_000 >= stopAt) return true;
      await run.quota.nextMinute();
    }
    if (Date.now() >= stopAt) return true;
  }
  return false;
}

/** Reads a page's changes in order. `reached` is the last change whose threads were all read; `stopped`, why the page wasn't finished. */
async function readChanges({ ctx, accountId, self, quota, through }: SyncRun, token: string, entries: NonNullable<HistoryPage["history"]>, stopAt: number):
  Promise<ReadResult & { reached?: string; stopped?: unknown }> {
  const result: ReadResult & { reached?: string } = { read: [], failed: [] };
  const unseen = [...new Set(entries.flatMap(threadsOf))].filter((threadId) => !through.has(threadId));
  const held = unseen.length ? await ctx.runQuery(internal.comma.gmailSync.heldThreadHistory, { accountId, threadIds: unseen }) : {};
  for (const [threadId, at] of Object.entries(held)) through.set(threadId, BigInt(at));
  // Gone from Gmail, or unreadable and noted. Only this page's changes may pass such a thread over: they were listed
  // before it was tried, so its next read covers them. A later page's change can come after that read, and needs its own.
  const finished = new Set<string>();
  for (const entry of entries) {
    if (Date.now() >= stopAt) return { ...result, stopped: "time" };
    const threadIds = threadsOf(entry).filter((threadId) => !finished.has(threadId) && (through.get(threadId) ?? 0n) < BigInt(entry.id));
    for (const threadId of threadIds) {
      const before = through.get(threadId);
      try {
        const { read, failed } = await readThreads(ctx, token, accountId, [threadId], false, self, { through, quota });
        result.read.push(...read);
        result.failed.push(...failed);
        if (through.get(threadId) === before) finished.add(threadId);
      } catch (error) {
        return { ...result, stopped: error };
      }
    }
    result.reached = entry.id;
  }
  return result;
}

type Syncing = { id: string; until: number; again?: boolean };
const syncingOf = (row: { cursor?: string } | null): Syncing | null => row?.cursor ? JSON.parse(row.cursor) as Syncing : null;

/**
 * Takes the mailbox for one sync, or answers null when one has it, which then runs again once it ends. Every push asks
 * for a sync, and several at once would read the same threads and spend the quota without any of them getting further.
 */
export const beginSync = internalMutation({
  args: { accountId: v.id("comma_accounts") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { accountId }) => {
    const now = Date.now();
    const current = syncingOf(await syncRow(ctx, accountId, SYNCING_KEY));
    if (current && current.until > now) {
      if (!current.again) await writeSync(ctx, accountId, SYNCING_KEY, { cursor: JSON.stringify({ ...current, again: true }) });
      return null;
    }
    const id = `${now}-${Math.random().toString(36).slice(2)}`;
    await writeSync(ctx, accountId, SYNCING_KEY, { cursor: JSON.stringify({ id, until: now + SYNCING_MS }) });
    return id;
  },
});

/** Lets the mailbox go, and starts the next sync at once when changes are left or something asked meanwhile. */
export const endSync = internalMutation({
  args: { accountId: v.id("comma_accounts"), id: v.string(), more: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { accountId, id, more }) => {
    const current = syncingOf(await syncRow(ctx, accountId, SYNCING_KEY));
    if (current?.id !== id) return null;
    await writeSync(ctx, accountId, SYNCING_KEY, { cursor: JSON.stringify({ id, until: 0 }) });
    if (more || current.again) await ctx.scheduler.runAfter(0, internal.comma.gmailSync.sync, { accountId });
    return null;
  },
});

/** Brings the mailbox up to date, or as far as `budgetMs` allows; the rest goes straight to another run. A cursor Gmail forgot (404) resyncs the inbox. */
export async function syncMailbox(ctx: ActionCtx, accountId: Id<"comma_accounts">, budgetMs = SYNC_BUDGET_MS): Promise<void> {
  if (!(await gmailToken(ctx, accountId))) return;
  const id = await ctx.runMutation(internal.comma.gmailSync.beginSync, { accountId });
  if (!id) return;
  let more = false;
  try {
    more = await followHistory(ctx, accountId, Date.now() + budgetMs);
  } finally {
    await ctx.runMutation(internal.comma.gmailSync.endSync, { accountId, id, more });
  }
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
  args: { accountId: v.id("comma_accounts"), resync: v.boolean(), tries: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { accountId, resync, tries = 0 }) => {
    try {
      const token = await gmailToken(ctx, accountId);
      if (!token) return null;
      const cursor = await ctx.runQuery(internal.comma.gmailSync.historyCursor, { accountId });
      const kept = !resync && cursor && await remembers(token, cursor) ? cursor : undefined;
      const historyId = kept ?? (await googleApi<{ historyId: string }>(`${GMAIL_API}/profile`, { token })).historyId;
      const steps: Step[] = resync ? ["inbox"] : ["inbox", "recent"];
      await ctx.runMutation(internal.comma.gmailSync.beginBackfill, { accountId, historyId, steps: cursor && !kept ? [...steps, "left"] : steps });
    } catch (error) {
      // The sync that asks for a resync asks again on its own. Nothing else starts a new mailbox's backfill.
      if (resync) throw error;
      console.error("gmail: the backfill could not start, trying again", error);
      await ctx.scheduler.runAfter(rateLimitWait(tries, 30_000), internal.comma.gmailSync.startBackfill, { accountId, resync, tries: tries + 1 });
    }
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
 * What a backfill waits out instead of counting: a rate limit, and a token that ran out partway through a page, since a
 * page takes minutes. The next try gets a new token, or stops there if Google withdrew the mailbox's access.
 */
const readAgainLater = (error: unknown): boolean => error instanceof GoogleApiError && (error.rateLimited || error.status === 401);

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
    let delay: number;
    const pace = new EvenPace();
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
      if ((state.failures ?? 0) + 1 < PAGE_TRIES) for (const threadId of threadIds) await readThread(ctx, token, accountId, threadId, true, self, { quota: pace });
      // Saved thread by thread: a page takes minutes, and the sync may note one of its threads after it was read here.
      else for (const threadId of threadIds) await ctx.runMutation(internal.comma.gmailSync.saveUnreadable, { accountId, ...await readThreads(ctx, token, accountId, [threadId], true, self, { quota: pace }) });
      if (step === "left") {
        next = remainingLeft?.length ? { run, steps: state.steps, left: remainingLeft } : { run, steps: state.steps.slice(1) };
      } else {
        next = nextPageToken ? { run, steps: state.steps, pageToken: nextPageToken } : { run, steps: state.steps.slice(1) };
      }
      delay = Math.max(STEP_MS, pace.owedMs());
    } catch (error) {
      const carried = step === "left" && leftPool ? { left: leftPool } : {};
      if (readAgainLater(error)) {
        const rateLimits = (state.rateLimits ?? 0) + 1;
        next = { ...state, ...carried, rateLimits };
        delay = rateLimitWait(rateLimits, 30_000);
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

/** One page of held threads per step. A rate limit or a lapsed token retries the same page later; any other error stops the run, with its error in the logs. */
export const filesBackfill = internalAction({
  args: { accountId: v.id("comma_accounts"), cursor: v.union(v.string(), v.null()), rateLimits: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { accountId, cursor, rateLimits = 0 }) => {
    const token = await gmailToken(ctx, accountId);
    if (!token) return null;
    const page = await ctx.runQuery(internal.comma.gmailSync.heldThreads, { accountId, cursor });
    const self = await ctx.runQuery(internal.comma.gmailSync.selfHandles, { accountId });
    const pace = new EvenPace();
    try {
      for (const threadId of page.threadIds) await readThread(ctx, token, accountId, threadId, true, self, { quota: pace, bodies: true });
    } catch (error) {
      if (!readAgainLater(error)) throw error;
      await ctx.scheduler.runAfter(rateLimitWait(rateLimits, 30_000), internal.comma.gmailSync.filesBackfill, { accountId, cursor, rateLimits: rateLimits + 1 });
      return null;
    }
    if (!page.done) await ctx.scheduler.runAfter(Math.max(STEP_MS, pace.owedMs()), internal.comma.gmailSync.filesBackfill, { accountId, cursor: page.cursor });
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
