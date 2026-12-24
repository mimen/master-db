import { ConvexError } from "convex/values";

import { internal } from "../_generated/api";
import { httpAction } from "../_generated/server";
import { jsonResponse } from "../_lib/http";

import { checkBridgeAuth } from "./bridgeAuth";
import { internalMutation } from "./changeLog";

/**
 * POST /comma/ingest/<kind>. Bearer COMMA_BRIDGE_SECRET. The body is exactly
 * the args object of the matching internal mutation in ./internal.ts; the
 * mutation's validators reject anything malformed, so this layer only
 * authenticates and routes. See apps/imsg/docs/convex-ingest-contract.md.
 */
const ROUTES = {
  account: internal.comma.accounts.ensure,
  ephemeral: (internal.comma as typeof internal.comma & { presence: { publish: import("convex/server").FunctionReference<"mutation", "internal", { state: import("convex/values").Infer<typeof import("./presence").ephemeralInput> }, boolean> } }).presence.publish,
  conversations: internal.comma.internal.upsertConversations,
  deleteChat: (internal.comma as typeof internal.comma & { deletions: { deleteChat: import("convex/server").FunctionReference<"mutation", "internal"> } }).deletions.deleteChat,
  messages: internal.comma.internal.upsertMessages,
  attachments: internal.comma.internal.upsertAttachments,
  transcript: internal.comma.internal.setTranscript,
  media: (internal as unknown as { comma: { media: { bridgeMedia: import("convex/server").FunctionReference<"mutation", "internal", { request: import("./media").MediaBridgeRequest }, string | boolean> } } }).comma.media.bridgeMedia,
  storage: internal.comma.internal.setAttachmentStorage,
  photo: internal.comma.photos.setContactPhoto,
  groupPhoto: internal.comma.groupPhotos.setGroupPhoto,
  mediaBacklog: internal.comma.internal.mediaBacklog,
  scheduled: internal.comma.internal.replaceScheduled,
  unread: (internal.comma.internal as typeof internal.comma.internal & { replaceUnread: import("convex/server").FunctionReference<"mutation", "internal"> }).replaceUnread,
  sync: internal.comma.internal.markSyncState,
  suggestions: internal.comma.internal.setSuggestions,
  suggestionShelves: (internal.comma as unknown as { suggestions: { publish: import("convex/server").FunctionReference<"mutation", "internal", { update: import("./suggestions").ShelfUpdate }, boolean> } }).suggestions.publish,
  claim: internal.comma.outbox.claimOutbox,
  complete: internal.comma.outbox.completeOutbox,
  renew: internal.comma.outbox.renewOutbox,
  agentClaim: internal.comma.agent.agentClaim,
  agentRecover: internal.comma.agent.agentRecover,
  agentChat: internal.comma.agent.agentChat,
  agentItems: internal.comma.agent.agentItems,
  agentHeartbeat: internal.comma.agent.agentHeartbeat,
  agentDraft: internal.comma.agent.agentDraft,
  agentRequestSend: internal.comma.agent.agentRequestSend,
  agentContext: internal.comma.agentContext.agentContext,
  agentSearch: internal.comma.agentContext.agentSearch,
  agentPeople: internal.comma.agentContext.agentPeople,
  agentPersonContext: internal.comma.agentContext.agentPersonContext,
  agentAttachment: internal.comma.agentContext.agentAttachment,
  aiThread: internal.comma.agentContext.aiThread,
  aiSentText: internal.comma.agentContext.aiSentText,
  agentRecordUpload: internal.comma.drafts.recordUpload,
  todaySchedule: internal.comma.today.todaySchedule,
  todayClaim: internal.comma.today.todayClaim,
  todayCandidates: internal.comma.today.todayCandidates,
  todayFinish: internal.comma.today.todayFinish,
  personSummaryContext: internal.comma.personSummaries.personSummaryContext,
  personSummaryPublish: internal.comma.personSummaries.personSummaryPublish,
} as const;

export type IngestKind = keyof typeof ROUTES;

export function ingestKind(pathname: string): IngestKind | null {
  const kind = pathname.replace(/^\/comma\/ingest\//, "");
  return Object.prototype.hasOwnProperty.call(ROUTES, kind) ? (kind as IngestKind) : null;
}

export const handleIngest = httpAction(async (ctx, request) => {
  const denied = checkBridgeAuth(request);
  if (denied) return denied;
  const kind = ingestKind(new URL(request.url).pathname);
  if (!kind) return jsonResponse({ ok: false, error: "unknown ingest kind" }, 404);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: "invalid JSON" }, 400);
  }
  try {
    // The mutation's arg validator is the schema check for `body`.
    const result: unknown = await ctx.runMutation(ROUTES[kind], body as never);
    return jsonResponse({ ok: true, result }, 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const clientError = error instanceof ConvexError || /ArgumentValidationError|Validator error:/.test(message);
    return jsonResponse({ ok: false, error: message }, clientError ? 400 : 500);
  }
});

export const generateUploadUrl = internalMutation({
  args: {},
  handler: async (ctx) => await ctx.storage.generateUploadUrl(),
});

/** POST /comma/ingest-upload-url: a single-use URL the bridge uploads a thumbnail or original to. */
export const handleUploadUrl = httpAction(async (ctx, request) => {
  const denied = checkBridgeAuth(request);
  if (denied) return denied;
  const url: string = await ctx.runMutation(internal.comma.ingest.generateUploadUrl, {});
  return jsonResponse({ ok: true, url }, 200);
});
