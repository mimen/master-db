import { v } from "convex/values";

import { EMOJI_RUNS } from "../../apps/imsg/shared/emoji";
import { isPendingGuid } from "../../apps/imsg/shared/pending-send";
import { keyEmoji } from "../../apps/imsg/shared/platform-profile";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, internalQuery, type ActionCtx, type MutationCtx } from "../_generated/server";
import { slackMessage, type CommandResult, type CommaRoute } from "../schema/comma/validators";

import { internalMutation } from "./changeLog";
import { slack } from "./conversationIdentity";
import { findMessage } from "./conversationLookup";
import { NotSentError } from "./laneRegistry";
import { MODEL_TEXT_UNSET } from "./messageShape";
import { completePendingSend, refreshLastMessage } from "./pendingSends";
import { messageKey } from "./reactions";
import { applyReaction } from "./reactionStore";
import { slackApi, SlackApiError, type SlackParams } from "./slackApi";
import { slackToken } from "./slackAuth";
import { COMMA_SEND_EVENT, parseSlackFile, parseSlackMessage, retractSlackMessage, type SlackMessage } from "./slackEvents";
import { isSlackFileUrl } from "./slackFiles";
import { slackRefOf, writeSlackBatch } from "./slackSync";

/**
 * The Slack lane: Convex runs each command against Slack's Web API as Milad (laneRegistry.ts). A confirmed command's
 * effect lands at once in applySlackResult, without waiting for Slack's own event. A send whose outcome is unknown is
 * looked for in Slack's history, never posted again.
 */

type OutboxRow = Doc<"comma_outbox">;
type SlackRoute = Extract<CommaRoute, { platform: "slack" }>;

/** Slack codes that may come after Slack acted. Every other error code, a 4xx and a 429 are Slack refusing first. */
const AMBIGUOUS = new Set(["internal_error", "fatal_error", "request_timeout", "service_unavailable"]);

/** One write. `settled` is the code that means Slack already holds what was asked (a reaction it already has). */
async function call<T>(method: string, params: SlackParams, token: string, settled?: string): Promise<T | undefined> {
  try {
    return await slackApi<T>(method, params, token);
  } catch (error) {
    if (!(error instanceof SlackApiError)) throw error;
    if (error.code === settled) return undefined;
    if (AMBIGUOUS.has(error.code) || error.code.startsWith("http_5")) throw error;
    throw new NotSentError(error.message);
  }
}

/** Slack reads `&`, `<` and `>` as markup, so plain text goes out as entities. */
const escapeMrkdwn = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A message id's ts, or a refusal when the id is not this channel's. */
function tsOf(route: SlackRoute, guid: string): string {
  if (!guid.startsWith(`${route.channel}:`)) throw new NotSentError("That message isn't in this conversation");
  return guid.slice(route.channel.length + 1);
}

/** The thread a send goes into: the conversation's own thread, or the message it replies to. */
function sendThread(route: SlackRoute, replyToGuid: string | undefined): string | undefined {
  return route.threadTs ?? (replyToGuid ? tsOf(route, replyToGuid) : undefined);
}

/** The emoji Comma offers, by the name Slack reacts with. Comma refuses any other before calling Slack. */
const OFFERED: Readonly<Record<string, string>> = {
  "👍": "+1", "👎": "-1", "❤️": "heart", "♥️": "hearts", "😂": "joy", "‼️": "bangbang", "❓": "question", "🙏": "pray",
  "🔥": "fire", "🥹": "face_holding_back_tears", "😍": "heart_eyes", "🤣": "rolling_on_the_floor_laughing", "💙": "blue_heart",
  "🫶": "heart_hands", "👌": "ok_hand", "😮": "open_mouth", "😭": "sob", "🎉": "tada", "💯": "100", "👀": "eyes", "✨": "sparkles",
  "🙌": "raised_hands", "😅": "sweat_smile", "🥲": "smiling_face_with_tear", "💀": "skull", "🤝": "handshake", "😘": "kissing_heart",
  "🤔": "thinking_face", "✅": "white_check_mark", "😊": "blush", "👏": "clap", "😢": "cry",
};
const SLACK_EMOJI: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(OFFERED).map(([emoji, name]) => [bare(emoji), name]));

function bare(emoji: string): string {
  return emoji.replace(/️/g, "");
}

export function slackEmojiName(emoji: string): string | undefined {
  return SLACK_EMOJI[bare(emoji)];
}

const SLACK_NAME_EMOJI: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(OFFERED).map(([emoji, name]) => [name, emoji]));

/**
 * What a reaction Slack names shows as: the emoji Comma offers under that name, so Milad's own echo matches the key he
 * sent, skin tone aside; else `:name:`.
 */
export function slackNameEmoji(name: string): string {
  const base = name.split("::")[0]!;
  return SLACK_NAME_EMOJI[base === "thumbsup" ? "+1" : base === "thumbsdown" ? "-1" : base] ?? `:${base}:`;
}

type ShareEntry = { ts?: unknown; thread_ts?: unknown };

/** Finds the message ts Slack recorded for sharing this file into `channel` (and `threadTs`, when threaded). */
function shareTsIn(rawFile: unknown, channel: string, threadTs?: string): string | undefined {
  if (typeof rawFile !== "object" || rawFile === null) return undefined;
  const shares = (rawFile as { shares?: unknown }).shares;
  if (typeof shares !== "object" || shares === null) return undefined;
  const buckets = shares as { private?: Record<string, unknown>; public?: Record<string, unknown> };
  const entries = [
    ...(Array.isArray(buckets.private?.[channel]) ? buckets.private[channel] : []),
    ...(Array.isArray(buckets.public?.[channel]) ? buckets.public[channel] : []),
  ].filter((entry): entry is ShareEntry => typeof entry === "object" && entry !== null && typeof (entry as ShareEntry).ts === "string");
  if (threadTs) {
    const matched = entries.find((entry) => entry.thread_ts === threadTs) ?? entries.find((entry) => entry.thread_ts === undefined);
    return matched ? (matched.ts as string) : undefined;
  }
  return entries[0]?.ts as string | undefined;
}

/** How long one message's files may take to upload. Nothing is shared yet, so giving up fails the send and lets the sends behind it go on. */
const UPLOAD_MS = 3 * 60_000;

export async function executeSlack(ctx: ActionCtx, row: OutboxRow): Promise<CommandResult> {
  const { route, payload } = row;
  if (route?.platform !== "slack") throw new NotSentError("Not a Slack command");
  const token = await slackToken(ctx, route.accountId).catch(() => null);
  if (!token) throw new NotSentError("Slack is not connected");
  const { channel } = route;
  switch (payload.kind) {
    case "send": {
      const threadTs = sendThread(route, payload.replyToGuid);
      const text = escapeMrkdwn(payload.text);
      const posted = await call<{ ts?: string; message?: unknown }>("chat.postMessage", {
        channel, text, thread_ts: threadTs,
        metadata: JSON.stringify({ event_type: COMMA_SEND_EVENT, event_payload: { clientKey: row.clientKey } }),
      }, token);
      const message = parseSlackMessage(posted?.message);
      const ts = message?.ts ?? posted?.ts;
      if (!ts) throw new Error("Slack confirmed the send without its ts");
      const user = message?.user ?? await ctx.runQuery(internal.comma.slackSync.accountSelf, { accountId: route.accountId });
      const sent = { ...message, ts, user, text: message?.text ?? text, ...(threadTs ? { threadTs } : {}), clientKey: row.clientKey };
      return { kind: "send", guid: slack.messageGuid(channel, ts), slack: sent };
    }
    case "sendAttachment": {
      const files = [
        { storageId: payload.storageId, filename: payload.filename, mimeType: payload.mimeType },
        ...(payload.extraFiles ?? []),
      ];
      // Phase 1: read every blob from Convex storage before touching Slack, so nothing sends partially.
      const blobs: { filename: string; mimeType: string; blob: Blob }[] = [];
      for (const file of files) {
        const blob = await ctx.storage.get(file.storageId);
        if (!blob || blob.size === 0) throw new NotSentError(`Attachment ${file.filename} is missing or empty`);
        blobs.push({ filename: file.filename, mimeType: file.mimeType, blob });
      }
      // Phase 2: upload every file to Slack before sharing any of them to the channel.
      const uploaded: { fileId: string; filename: string }[] = [];
      const uploading = AbortSignal.timeout(UPLOAD_MS);
      for (const { filename, mimeType, blob } of blobs) {
        try {
          const ticket = await slackApi<{ upload_url?: string; file_id?: string }>(
            "files.getUploadURLExternal",
            { filename, length: blob.size },
            token,
          );
          if (!ticket.file_id || !ticket.upload_url || !isSlackFileUrl(ticket.upload_url)) {
            throw new Error("Slack returned an invalid upload URL");
          }
          const response = await fetch(ticket.upload_url, {
            method: "POST",
            headers: { "Content-Type": mimeType || "application/octet-stream" },
            body: blob,
            signal: uploading,
          });
          if (!response.ok) throw new Error(`Slack file upload failed: http_${response.status}`);
          uploaded.push({ fileId: ticket.file_id, filename });
        } catch (error) {
          throw new NotSentError(error instanceof Error ? error.message : String(error));
        }
      }
      // Phase 3: share all uploaded files atomically in one Slack message.
      const trimmedCaption = payload.caption?.trim() ?? "";
      const caption = trimmedCaption ? escapeMrkdwn(trimmedCaption) : undefined;
      const completed = await call<{ files?: unknown[] }>("files.completeUploadExternal", {
        files: JSON.stringify(uploaded.map(({ fileId, filename }) => ({ id: fileId, title: filename }))),
        channel_id: channel,
        ...(route.threadTs ? { thread_ts: route.threadTs } : {}),
        ...(caption ? { initial_comment: caption } : {}),
      }, token);
      // Phase 4: extract the share ts and parsed files; fall back once to files.info without ever turning a confirmed share into unknown.
      const rawFiles = Array.isArray(completed?.files) ? completed.files : [];
      let ts = rawFiles.map((file) => shareTsIn(file, channel, route.threadTs)).find((found) => found !== undefined);
      const parsedFiles = rawFiles.flatMap(parseSlackFile);
      if (!ts && uploaded[0]) {
        try {
          const info = await slackApi<{ file?: unknown }>("files.info", { file: uploaded[0].fileId }, token);
          ts = shareTsIn(info.file, channel, route.threadTs);
          if (info.file) {
            const [enriched] = parseSlackFile(info.file);
            if (enriched) {
              const idx = parsedFiles.findIndex((file) => file.id === enriched.id);
              if (idx >= 0) parsedFiles[idx] = { ...parsedFiles[idx], ...enriched };
              else parsedFiles.push(enriched);
            }
          }
        } catch {
          // Confirmed share; ignore lookup errors so the send stays sent.
        }
      }
      if (!ts) return { kind: "sendAttachment", ok: true };
      const user = await ctx.runQuery(internal.comma.slackSync.accountSelf, { accountId: route.accountId });
      const sent: SlackMessage = {
        ts,
        user,
        text: caption ?? "",
        ...(route.threadTs ? { threadTs: route.threadTs } : {}),
        clientKey: row.clientKey,
        ...(parsedFiles.length ? { files: parsedFiles } : {}),
      };
      return { kind: "sendAttachment", ok: true, guid: slack.messageGuid(channel, ts), slack: sent };
    }
    case "react": {
      const emoji = keyEmoji(payload.reaction);
      const name = emoji ? slackEmojiName(emoji) : undefined;
      if (!name) throw new NotSentError("Slack can't send that reaction");
      await call(payload.remove ? "reactions.remove" : "reactions.add", { channel, timestamp: tsOf(route, payload.messageGuid), name }, token,
        payload.remove ? "no_reaction" : "already_reacted");
      return { kind: "react", ok: true };
    }
    case "edit":
      await call("chat.update", { channel, ts: tsOf(route, payload.messageGuid), text: escapeMrkdwn(payload.text) }, token);
      return { kind: "edit", ok: true };
    case "unsend":
      await call("chat.delete", { channel, ts: tsOf(route, payload.messageGuid) }, token, "message_not_found");
      return { kind: "unsend", ok: true };
    case "markRead": {
      // Slack has no API that marks a thread read, so a thread's read state stays in Comma.
      const ts = route.threadTs || !row.conversationId ? null
        : await ctx.runQuery(internal.comma.slackLane.newestTs, { conversationId: row.conversationId, channel });
      if (ts) await call("conversations.mark", { channel, ts }, token);
      return { kind: "markRead", ok: true };
    }
    default:
      throw new NotSentError(`Slack can't run ${payload.kind}`);
  }
}

export const newestTs = internalQuery({
  args: { conversationId: v.id("comma_conversations"), channel: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { conversationId, channel }) => {
    for await (const message of ctx.db.query("comma_messages")
      .withIndex("by_conversation_date", (q) => q.eq("conversationId", conversationId)).order("desc")) {
      if (!isPendingGuid(message.guid) && message.guid.startsWith(`${channel}:`)) return message.guid.slice(channel.length + 1);
    }
    return null;
  },
});

/** A sent message, written as an event would write it, so a reply lands in its thread's conversation as its echo would. */
async function landSlackSend(ctx: MutationCtx, accountId: Id<"comma_accounts">, conversationId: Id<"comma_conversations">, message: SlackMessage) {
  const conversation = await ctx.db.get(conversationId);
  if (!conversation) return;
  await writeSlackBatch(ctx, accountId, [], [{ ref: slackRefOf(conversation), messages: [message] }]);
}

/** What a confirmed Slack command changes in Convex, before Slack's event says so. */
export async function applySlackResult(ctx: MutationCtx, row: OutboxRow): Promise<void> {
  const { route, payload, conversationId, result } = row;
  if (route?.platform !== "slack" || !conversationId) return;
  switch (payload.kind) {
    case "send":
      if (result?.kind === "send" && "slack" in result) await landSlackSend(ctx, route.accountId, conversationId, result.slack);
      return;
    case "sendAttachment":
      if (result?.kind === "sendAttachment" && "slack" in result && result.slack) await landSlackSend(ctx, route.accountId, conversationId, result.slack);
      return;
    case "react": {
      const emoji = keyEmoji(payload.reaction);
      await applyReaction(ctx, {
        platform: "slack", conversationId, targetKey: messageKey("slack", route.accountId, payload.messageGuid), key: payload.reaction,
        ...(emoji ? { emoji } : {}), isFromMe: true, at: row.createdAt, removed: payload.remove,
      });
      return;
    }
    case "edit": {
      const message = await findMessage(ctx, { platform: "slack", accountId: route.accountId }, payload.messageGuid);
      if (!message) return;
      // The text went out escaped, so it reads back as exactly what was typed, with no mentions or links in it.
      const now = Date.now();
      await ctx.db.patch(message._id, {
        ...MODEL_TEXT_UNSET, ...(message.threadRef ? { threadRef: message.threadRef } : {}),
        text: payload.text, mentions: [], mentionsMe: false, edited: true, dateEdited: now, sourceVersion: now,
      });
      await refreshLastMessage(ctx, message.conversationId);
      return;
    }
    case "unsend":
      await retractSlackMessage(ctx, route.accountId, payload.messageGuid);
      return;
  }
}

// ---- Unknown sends: looked for in Slack at 20 seconds and again at 2 minutes, never posted again. ----

const FIRST_CHECK_MS = 20_000;
const LAST_CHECK_MS = 2 * 60_000;
/** How far before its enqueue a send's message may be dated, for clock skew between Convex and Slack. */
const SKEW_MS = 15_000;

/** Schedules the check for a Slack send or attachment send that ended unknown. Every other row passes through. */
export async function checkUnknownSend(ctx: MutationCtx, row: OutboxRow): Promise<void> {
  if (row.lane !== "slack" || (row.payload.kind !== "send" && row.payload.kind !== "sendAttachment")) return;
  await ctx.scheduler.runAfter(FIRST_CHECK_MS, internal.comma.slackLane.findSend, { clientKey: row.clientKey, last: false });
}

/** Whether a word is the one sent, with any name in place of its emoji. */
function sameWord(held: string, sent: string): boolean {
  if (held === sent) return true;
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let pattern = "";
  let from = 0;
  for (const { 0: emoji, index } of sent.matchAll(EMOJI_RUNS)) {
    pattern += `${literal(sent.slice(from, index))}(?::[^\\s:]+:|${literal(emoji)})+`;
    from = index + emoji.length;
  }
  return from > 0 && new RegExp(`^${pattern}${literal(sent.slice(from))}$`, "u").test(held);
}

/** Whether Slack's copy of a caption is the one sent. Slack names emoji (`:tada:`) and wraps links (`<https://a.test|a.test>`). */
function sameCaption(held: string, sent: string): boolean {
  const unwrapped = held.replace(/<(?:https?:|mailto:)[^>|]*\|([^>]*)>/g, "$1").replace(/<((?:https?:|mailto:)[^>]*)>/g, "$1");
  const [heldWords, sentWords] = [unwrapped.trim().split(/\s+/), sent.trim().split(/\s+/)];
  return heldWords.length === sentWords.length && heldWords.every((word, index) => sameWord(word, sentWords[index]!));
}

function hasExpectedFiles(message: SlackMessage, expectedFilenames: readonly string[]): boolean {
  const remaining = (message.files ?? []).map((file) => file.name).filter((name): name is string => name !== undefined);
  for (const expected of expectedFilenames) {
    const idx = remaining.indexOf(expected);
    if (idx < 0) return false;
    remaining.splice(idx, 1);
  }
  return true;
}

/** Milad's messages since the send was queued that could be it: its own clientKey first, then the same text or files. */
async function candidates(
  ctx: ActionCtx,
  row: OutboxRow,
  route: SlackRoute,
  payload: Extract<OutboxRow["payload"], { kind: "send" | "sendAttachment" }>,
): Promise<SlackMessage[]> {
  const token = await slackToken(ctx, route.accountId);
  if (!token) return [];
  const self = await ctx.runQuery(internal.comma.slackSync.accountSelf, { accountId: route.accountId });
  const threadTs = payload.kind === "send" ? sendThread(route, payload.replyToGuid) : route.threadTs;
  const params = { channel: route.channel, oldest: ((row.createdAt - SKEW_MS) / 1000).toFixed(6), include_all_metadata: true, limit: 100 };
  const page = await slackApi<{ messages?: unknown[] }>(threadTs ? "conversations.replies" : "conversations.history",
    threadTs ? { ...params, ts: threadTs } : params, token);
  const mine = (page.messages ?? []).map(parseSlackMessage).filter((message): message is SlackMessage => message?.user === self);
  if (payload.kind === "sendAttachment") {
    const expectedFilenames = [payload.filename, ...(payload.extraFiles ?? []).map((file) => file.filename)];
    const sent = escapeMrkdwn(payload.caption?.trim() ?? "");
    return mine
      .filter((message) => sameCaption(message.text, sent) && hasExpectedFiles(message, expectedFilenames))
      .sort((a, b) => Number(a.ts) - Number(b.ts));
  }
  const sent = escapeMrkdwn(payload.text);
  return [
    ...mine.filter((message) => message.clientKey === row.clientKey),
    ...mine.filter((message) => message.clientKey === undefined && message.text === sent).sort((a, b) => Number(a.ts) - Number(b.ts)),
  ];
}

export const findSend = internalAction({
  args: { clientKey: v.string(), last: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { clientKey, last }) => {
    const row = await ctx.runQuery(internal.comma.outbox.unknownSend, { clientKey });
    if (row?.route?.platform !== "slack" || (row.payload.kind !== "send" && row.payload.kind !== "sendAttachment")) return null;
    let found: SlackMessage[] = [];
    try {
      found = await candidates(ctx, row, row.route, row.payload);
    } catch {
      // Slack could not be read this time; the next check reads again, and after the last the send stays unknown.
    }
    const landed = found.length > 0 && await ctx.runMutation(internal.comma.slackLane.landFoundSend, { clientKey, candidates: found });
    if (!landed && !last) await ctx.scheduler.runAfter(LAST_CHECK_MS - FIRST_CHECK_MS, internal.comma.slackLane.findSend, { clientKey, last: true });
    return null;
  },
});

/** The first candidate no other send already owns becomes this send's message, and the send is sent. */
export const landFoundSend = internalMutation({
  args: { clientKey: v.string(), candidates: v.array(slackMessage) },
  returns: v.boolean(),
  handler: async (ctx, { clientKey, candidates: found }) => {
    const row = await ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", clientKey)).unique();
    if (row?.status !== "unknown" || row.route?.platform !== "slack" || !row.conversationId) return false;
    if (row.payload.kind !== "send" && row.payload.kind !== "sendAttachment") return false;
    for (const message of found) {
      const guid = slack.messageGuid(row.route.channel, message.ts);
      const owner = await ctx.db.query("comma_outbox").withIndex("by_resultGuid", (q) => q.eq("resultGuid", guid)).first();
      if (owner && owner.clientKey !== clientKey) continue;
      const sent = { ...message, clientKey };
      const result: CommandResult = row.payload.kind === "sendAttachment"
        ? { kind: "sendAttachment", ok: true, guid, slack: sent }
        : { kind: "send", guid, slack: sent };
      await ctx.db.patch(row._id, { status: "sent", error: undefined, resultGuid: guid, result, foundAt: Date.now(), updatedAt: Date.now() });
      await landSlackSend(ctx, row.route.accountId, row.conversationId, sent);
      if (row.payload.kind === "send") await completePendingSend(ctx, clientKey, "sent", guid);
      return true;
    }
    return false;
  },
});
