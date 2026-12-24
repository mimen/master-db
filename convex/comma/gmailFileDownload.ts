"use node";

import { Buffer } from "node:buffer";

import { v } from "convex/values";

import { internal } from "../_generated/api";
import { internalAction } from "../_generated/server";

import { GMAIL_API, googleApi, GoogleApiError } from "./gmailApi";
import { findPart, type Part } from "./gmailMessage";

/** Larger files keep their row and tile, and are never fetched. Matches slackFiles.MAX_FILE_BYTES. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const FILE_RETRY_MS = [30_000, 120_000, 300_000];
const MAX_RATE_LIMIT_RETRIES = 10;

const part = v.object({ attachmentId: v.id("comma_attachments"), partId: v.string(), mimeType: v.string() });

/**
 * Decodes Gmail's base64url attachment data in Node (512 MiB heap) so files up to MAX_FILE_BYTES
 * never OOM the 64 MiB V8 action runtime.
 */
export function decodeGmailAttachment(data: string): Uint8Array<ArrayBuffer> {
  const buf = Buffer.from(data.replace(/\s+/g, ""), "base64url");
  return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

/** One message's parts, one at a time. Rate limits and transient errors hand the rest to a later run. */
export const downloadFiles = internalAction({
  args: { accountId: v.id("comma_accounts"), messageId: v.string(), parts: v.array(part), attempt: v.optional(v.number()), rateLimits: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { accountId, messageId, parts, attempt = 0, rateLimits = 0 }) => {
    let token: string | null;
    try {
      token = await ctx.runAction(internal.comma.gmailFiles.getAccessToken, { accountId });
    } catch (error) {
      const wait = FILE_RETRY_MS[attempt];
      if (wait !== undefined) {
        await ctx.scheduler.runAfter(wait, internal.comma.gmailFileDownload.downloadFiles, {
          accountId, messageId, parts, attempt: attempt + 1, rateLimits,
        });
        return null;
      }
      console.warn(`gmail files: no token for ${messageId}, its parts stay tiles`, error);
      return null;
    }
    if (!token) return null;
    const path = `${GMAIL_API}/messages/${encodeURIComponent(messageId)}`;
    let payload: Part | undefined;
    for (const [index, item] of parts.entries()) {
      try {
        payload ??= (await googleApi<{ payload?: Part }>(`${path}?format=full`, { token })).payload;
        const found = findPart(payload, item.partId);
        const data = found?.body?.data ?? (found?.body?.attachmentId
          ? (await googleApi<{ data?: string }>(`${path}/attachments/${encodeURIComponent(found.body.attachmentId)}`, { token })).data
          : undefined);
        if (!data) continue;
        const bytes = decodeGmailAttachment(data);
        if (!bytes.length || bytes.length > MAX_FILE_BYTES) continue;
        const originalStorageId = await ctx.storage.store(new Blob([bytes], { type: item.mimeType }));
        await ctx.runMutation(internal.comma.slackFiles.storeFile, { attachmentId: item.attachmentId, originalStorageId });
      } catch (error) {
        const rateLimited = error instanceof GoogleApiError && error.rateLimited;
        const transient = rateLimited || !(error instanceof GoogleApiError) || error.status >= 500;
        const wait = rateLimited ? (rateLimits < MAX_RATE_LIMIT_RETRIES ? 30_000 : undefined) : FILE_RETRY_MS[attempt];
        if (transient && wait !== undefined) {
          await ctx.scheduler.runAfter(wait, internal.comma.gmailFileDownload.downloadFiles, {
            accountId, messageId, parts: parts.slice(index), attempt: rateLimited ? attempt : attempt + 1,
            rateLimits: rateLimited ? rateLimits + 1 : rateLimits,
          });
          return null;
        }
        // Any permanent failure leaves this part a tile, and the rest still download.
        console.warn(`gmail files: part ${item.partId} of ${messageId} failed, it stays a tile`, error);
      }
    }
    return null;
  },
});
