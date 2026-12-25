import type { GenericId } from "convex/values";
import { fromBridgeMessage } from "@shared/imessage";
import { NOT_SENT_AFTER_MS, NOT_SENT_ERROR } from "@shared/pending-send";
import type { ConversationId, Message } from "@shared/types";
import { mediaApi } from "./media-api";
import { runCommand, type CommandPayload } from "./convex-commands";

/** A storageId is an attachment already stored and finalized, such as one an agent drafted. */
type AttachmentSource =
  | { uri: string; blob?: never; storageId?: never }
  | { blob: Blob; uri?: never; storageId?: never }
  | { storageId: GenericId<"_storage">; uri?: never; blob?: never };
type UnstoredSource = Exclude<AttachmentSource, { storageId: GenericId<"_storage"> }>;
export type AttachmentItem = AttachmentSource & { filename: string; mimeType: string };
export type AttachmentUpload = AttachmentItem & { caption?: string; isAudioMessage: boolean; extraFiles?: readonly AttachmentItem[] };
export type AttachmentFile = UnstoredSource & { filename: string; mimeType: string };
export type SendAttachmentResult = { message: Message } | { ok: true; guid?: string };
export interface StoreDeps {
  generateUploadUrl(): Promise<string>;
  finalizeUpload(args: { storageId: GenericId<"_storage">; filename: string; mimeType: string }): Promise<unknown>;
  fetch(url: string, init?: RequestInit): Promise<Pick<Response, "ok" | "status" | "json">>;
  readUri(uri: string): Promise<Blob | ArrayBuffer>;
}
export interface AttachmentUploadDeps extends StoreDeps {
  send(conversationId: ConversationId, payload: Extract<CommandPayload, { kind: "sendAttachment" }>): Promise<SendAttachmentResult>;
}
export interface StoredAttachment { storageId: GenericId<"_storage">; size: number }

async function ensureStored(deps: StoreDeps, item: AttachmentItem): Promise<{ storageId: GenericId<"_storage">; filename: string; mimeType: string }> {
  const storageId = item.storageId ?? (await storeAttachmentVia(deps, item as AttachmentFile)).storageId;
  return { storageId, filename: item.filename, mimeType: item.mimeType };
}

/** Convex answers at once unless the device is offline, and a send that waited this long would go out after the user gave up on it. */
async function inTime<T>(step: () => Promise<T>): Promise<T> {
  const askedAt = Date.now();
  const answer = await step();
  if (Date.now() - askedAt >= NOT_SENT_AFTER_MS) throw new Error(NOT_SENT_ERROR);
  return answer;
}

export async function uploadAndSendAttachmentVia(via: AttachmentUploadDeps, conversationId: ConversationId, attachment: AttachmentUpload): Promise<Message | null> {
  // Only the waits for Convex count toward the deadline. The upload itself may take as long as the file needs.
  const deps: AttachmentUploadDeps = {
    ...via,
    generateUploadUrl: () => inTime(() => via.generateUploadUrl()),
    finalizeUpload: (args) => inTime(() => via.finalizeUpload(args)),
  };
  const primary = await ensureStored(deps, attachment);
  const extraFiles: Array<{ storageId: GenericId<"_storage">; filename: string; mimeType: string }> = [];
  for (const extra of attachment.extraFiles ?? []) {
    extraFiles.push(await ensureStored(deps, extra));
  }
  const sent = await deps.send(conversationId, {
    kind: "sendAttachment", storageId: primary.storageId, filename: primary.filename, mimeType: primary.mimeType,
    ...(attachment.caption !== undefined ? { caption: attachment.caption } : {}), isAudioMessage: attachment.isAudioMessage,
    ...(extraFiles.length ? { extraFiles } : {}),
  });
  return "message" in sent ? sent.message : null;
}

/** Uploads and finalizes the bytes without sending them, as an agent ask needs. */
export async function storeAttachmentVia(deps: StoreDeps, attachment: AttachmentFile): Promise<StoredAttachment> {
  const source = attachment.blob ?? await deps.readUri(attachment.uri ?? "");
  const bytes = source instanceof ArrayBuffer ? source : source.slice(0, source.size, attachment.mimeType);
  const uploadUrl = await deps.generateUploadUrl();
  const response = await deps.fetch(uploadUrl, { method: "POST", headers: { "Content-Type": attachment.mimeType }, body: bytes });
  if (!response.ok) throw new Error(`Attachment upload HTTP ${response.status}`);
  const result: unknown = await response.json();
  if (!result || typeof result !== "object" || !("storageId" in result) || typeof result.storageId !== "string") throw new Error("Upload did not return a storage ID");
  const storageId = result.storageId as GenericId<"_storage">;
  await deps.finalizeUpload({ storageId, filename: attachment.filename, mimeType: attachment.mimeType });
  return { storageId, size: bytes instanceof ArrayBuffer ? bytes.byteLength : bytes.size };
}

async function productionDeps(): Promise<StoreDeps> {
  const { convexClient } = await import("./identity");
  const { Platform } = await import("react-native");
  return {
    generateUploadUrl: () => convexClient.mutation(mediaApi.generateAttachmentUploadUrl, {}),
    finalizeUpload: (args) => convexClient.mutation(mediaApi.finalizeUpload, args),
    fetch: async (url, init) => Platform.OS === "web" ? fetch(url, init) : (await import("expo/fetch")).fetch(url, init),
    readUri: async (uri) => {
      if (Platform.OS !== "web") {
        const { File } = await import("expo-file-system");
        return new File(uri).arrayBuffer();
      }
      const response = await fetch(uri);
      if (!response.ok) throw new Error(`Attachment read HTTP ${response.status}`);
      return response.blob();
    },
  };
}

export async function uploadAndSendAttachment(conversationId: ConversationId, attachment: AttachmentUpload): Promise<Message | null> {
  return uploadAndSendAttachmentVia({
    ...await productionDeps(),
    send: async (chat, payload) => {
      const result = await runCommand(chat, payload);
      return "message" in result ? { message: fromBridgeMessage(result.message) } : { ok: true, ...(result.guid ? { guid: result.guid } : {}) };
    },
  }, conversationId, attachment);
}

export async function storeAttachment(attachment: AttachmentFile): Promise<StoredAttachment> {
  return storeAttachmentVia(await productionDeps(), attachment);
}
