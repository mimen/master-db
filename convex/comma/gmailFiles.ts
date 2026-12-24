import { v, type Infer } from "convex/values";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction, type MutationCtx } from "../_generated/server";
import type { gmailMessageValue } from "../schema/comma/validators";

import { gmailToken } from "./googleAuth";
import { MAX_FILE_BYTES } from "./slackFiles";

/**
 * Attachments on Gmail messages, as Comma attachments. Ingest writes a row per attachment part from a full read, and a
 * scheduled Node action (`gmailFileDownload.downloadFiles`) copies each into storage with users.messages.attachments.get.
 * Gmail's attachment ids change between reads, so the download re-reads the message and finds each part by its partId.
 * A part over the cap, or one Gmail won't serve, keeps its row with no storage and shows as a tile with its name. A sent
 * message's parts are the stored files it was built from, so they need no download.
 */

type GmailMessageValue = Infer<typeof gmailMessageValue>;

export const gmailAttachmentGuid = (messageId: string, partId: string) => `${messageId}:${partId}`;

type DownloadPart = { attachmentId: Id<"comma_attachments">; partId: string; mimeType: string };

/** Writes a message's attachment parts it has no row for, and schedules downloads for any under the cap lacking stored bytes. Returns their guids. */
export async function writeGmailFiles(
  ctx: MutationCtx, accountId: Id<"comma_accounts">, conversationId: Id<"comma_conversations">, message: GmailMessageValue,
): Promise<string[]> {
  const attachments = message.attachments ?? [];
  if (!attachments.length) return [];
  const existing = new Map((await ctx.db.query("comma_attachments").withIndex("by_messageGuid", (q) => q.eq("messageGuid", message.id)).collect())
    .filter((row) => row.platform === "gmail" && row.accountId === accountId).map((row) => [row.guid, row]));
  const downloads: DownloadPart[] = [];
  for (const file of attachments) {
    const guid = gmailAttachmentGuid(message.id, file.partId);
    const prev = existing.get(guid);
    if (prev) {
      if (!prev.originalStorageId && file.size <= MAX_FILE_BYTES) {
        downloads.push({ attachmentId: prev._id, partId: file.partId, mimeType: file.mimeType });
      }
      continue;
    }
    const attachmentId = await ctx.db.insert("comma_attachments", {
      platform: "gmail", accountId, guid, messageGuid: message.id, conversationId, hideAttachment: false, sourceVersion: 0,
      filename: file.filename, mimeType: file.mimeType, totalBytes: file.size,
      gmail: { partId: file.partId, inline: file.inline, ...(file.contentId ? { contentId: file.contentId } : {}) },
      ...(file.storageId ? { originalStorageId: file.storageId } : {}),
    });
    if (!file.storageId && file.size <= MAX_FILE_BYTES) downloads.push({ attachmentId, partId: file.partId, mimeType: file.mimeType });
  }
  if (downloads.length) await ctx.scheduler.runAfter(0, internal.comma.gmailFileDownload.downloadFiles, { accountId, messageId: message.id, parts: downloads });
  return attachments.map((file) => gmailAttachmentGuid(message.id, file.partId));
}

/** Exposes Gmail token refresh to the `"use node"` file downloader without importing non-Node Convex modules there. */
export const getAccessToken = internalAction({
  args: { accountId: v.id("comma_accounts") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { accountId }) => await gmailToken(ctx, accountId),
});
