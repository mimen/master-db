import { v, type GenericId, type Infer } from "convex/values";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { internal } from "../../../../convex/_generated/api";
import type {
  CommaAttachmentInput,
  CommaConversationDoc,
  CommaMessageInput,
  syncStateDoc,
} from "../../../../convex/schema/comma/validators";
import { executorStatusFields, presenceFields } from "../../../../convex/schema/comma/validators";
import type { Config } from "../config";

const presenceValue = v.object(presenceFields);
const executorStatusValue = v.object(executorStatusFields);
export type ExecutorStatus = Infer<typeof executorStatusValue>;
export type EphemeralState = ({ kind: "presence" } & Infer<typeof presenceValue>) | ({ kind: "executorStatus" } & ExecutorStatus) | { kind: "typingCurrent"; clientKey: string; claimToken: string };

type Fields<T> = Omit<T, "_id" | "_creationTime">;
export type ConversationInput = Omit<Fields<CommaConversationDoc>, "primaryChatGuid" | "chatGuids" | "updatedAt" | "platform" | "accountId" | "kind"> & {
  chats: { chatGuid: string; lastMessageAt: number }[];
};
export type MessageRow = CommaMessageInput;
export type AttachmentRow = CommaAttachmentInput;

/** The account a batch writes for; withAccount stamps it on every batch that needs it. */
export interface BridgeAccount { platform: "imessage"; accountId: GenericId<"comma_accounts"> }
type Scoped = Partial<BridgeAccount>;
export type SyncInput = Omit<Fields<Infer<typeof syncStateDoc>>, "updatedAt" | "accountId"> & Scoped;

export interface Bodies {
  account: FunctionArgs<typeof internal.comma.accounts.ensure>;
  ephemeral: { state: EphemeralState };
  conversations: { conversations: ConversationInput[] } & Scoped;
  messages: { messages: MessageRow[] } & Scoped;
  attachments: { attachments: AttachmentRow[] } & Scoped;
  sync: SyncInput;
  suggestions: FunctionArgs<typeof internal.comma.internal.setSuggestions>;
  // Typed by hand: the committed generated API predates replaceUnread.
  unread: { chats: { chatGuid: string; count: number; firstAt: number }[] } & Scoped;
  scheduled: FunctionArgs<typeof internal.comma.internal.replaceScheduled>;
  claim: FunctionArgs<typeof internal.comma.outbox.claimOutbox>;
  renew: FunctionArgs<typeof internal.comma.outbox.renewOutbox>;
  complete: FunctionArgs<typeof internal.comma.outbox.completeOutbox>;
  storage: FunctionArgs<typeof internal.comma.internal.setAttachmentStorage>;
  transcript: FunctionArgs<typeof internal.comma.internal.setTranscript>;
  photo: FunctionArgs<typeof internal.comma.photos.setContactPhoto>;
  groupPhoto: FunctionArgs<typeof internal.comma.groupPhotos.setGroupPhoto>;
  mediaBacklog: FunctionArgs<typeof internal.comma.internal.mediaBacklog>;
  aiThread: FunctionArgs<typeof internal.comma.agentContext.aiThread>;
  aiSentText: FunctionArgs<typeof internal.comma.agentContext.aiSentText>;
  agentAttachment: FunctionArgs<typeof internal.comma.agentContext.agentAttachment>;
  personSummaryContext: FunctionArgs<typeof internal.comma.personSummaries.personSummaryContext>;
  personSummaryPublish: FunctionArgs<typeof internal.comma.personSummaries.personSummaryPublish>;
}
export interface Results {
  account: BridgeAccount["accountId"];
  ephemeral: boolean;
  conversations: Record<string, MessageRow["conversationId"]>;
  messages: { written: number; skipped: number };
  attachments: { written: number; skipped: number };
  sync: null;
  suggestions: null;
  unread: { changed: number; unresolved: number };
  scheduled: FunctionReturnType<typeof internal.comma.internal.replaceScheduled>;
  claim: FunctionReturnType<typeof internal.comma.outbox.claimOutbox>;
  renew: FunctionReturnType<typeof internal.comma.outbox.renewOutbox>;
  complete: FunctionReturnType<typeof internal.comma.outbox.completeOutbox>;
  storage: boolean;
  photo: boolean;
  groupPhoto: boolean;
  transcript: boolean;
  mediaBacklog: FunctionReturnType<typeof internal.comma.internal.mediaBacklog>;
  aiThread: FunctionReturnType<typeof internal.comma.agentContext.aiThread>;
  aiSentText: FunctionReturnType<typeof internal.comma.agentContext.aiSentText>;
  agentAttachment: FunctionReturnType<typeof internal.comma.agentContext.agentAttachment>;
  personSummaryContext: FunctionReturnType<typeof internal.comma.personSummaries.personSummaryContext>;
  personSummaryPublish: FunctionReturnType<typeof internal.comma.personSummaries.personSummaryPublish>;
}

/** Convex refuses a whole body for half an emoji anywhere in it, so that half goes as U+FFFD. */
const wholeCharacters = (_key: string, value: unknown) => typeof value === "string" ? value.replace(/\p{Surrogate}/gu, "\uFFFD") : value;

/** The kinds whose batches write for one account. */
const SCOPED_KINDS: ReadonlySet<keyof Bodies> = new Set(["conversations", "messages", "attachments", "unread", "scheduled", "sync"]);

/** An ingest that stamps the bridge's account on every batch that writes per account. */
export function withAccount(ingest: Pick<ConvexIngest, "post" | "upload">, account: BridgeAccount): Pick<ConvexIngest, "post" | "upload"> {
  return {
    upload: (bytes, contentType) => ingest.upload(bytes, contentType),
    post: (kind, body) => ingest.post(kind, SCOPED_KINDS.has(kind) ? { ...body, ...account } : body),
  };
}

export class ConvexIngest {
  constructor(private config: Pick<Config, "convexSiteUrl" | "commaBridgeSecret">) {}

  /** Uploads bytes to Convex file storage and returns the storage id. */
  async upload(bytes: Uint8Array, contentType: string): Promise<string> {
    const { convexSiteUrl, commaBridgeSecret } = this.config;
    if (!convexSiteUrl || !commaBridgeSecret) throw new Error("Comma bridge disabled");
    const issued = await fetch(`${convexSiteUrl}/comma/ingest-upload-url`, {
      method: "POST",
      headers: { Authorization: `Bearer ${commaBridgeSecret}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!issued.ok) throw new Error(`Comma upload URL HTTP ${issued.status}`);
    const { url } = await issued.json() as { url: string };
    const uploaded = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: bytes,
      signal: AbortSignal.timeout(300_000),
    });
    if (!uploaded.ok) throw new Error(`Comma upload HTTP ${uploaded.status}`);
    const { storageId } = await uploaded.json() as { storageId: string };
    return storageId;
  }

  post<K extends keyof Bodies>(kind: K, body: Bodies[K]): Promise<Results[K]> {
    return this.request<Results[K]>(kind, body);
  }

  /** Route access typed by the caller; the agent runner types its routes in agent/convex-port.ts. */
  async request<T>(kind: string, body: unknown): Promise<T> {
    const { convexSiteUrl, commaBridgeSecret } = this.config;
    if (!commaBridgeSecret) throw new Error("Comma bridge disabled, COMMA_BRIDGE_SECRET is unset");
    if (!convexSiteUrl) throw new Error("CONVEX_SITE_URL is unset");
    // Claiming twice after a lost response would abandon the first batch's leases.
    const retries = kind === "claim" || kind === "agentClaim" ? 0 : kind === "renew" ? 1 : 4;
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await fetch(`${convexSiteUrl}/comma/ingest/${kind}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${commaBridgeSecret}` },
          body: JSON.stringify(body, wholeCharacters),
          signal: AbortSignal.timeout(kind === "renew" ? 10_000 : 60_000),
        });
      } catch (error) {
        if (attempt >= retries) throw error;
        await Bun.sleep(250 * 2 ** attempt);
        continue;
      }
      if (response.status >= 500 && attempt < retries) {
        await response.text();
        await Bun.sleep(250 * 2 ** attempt);
        continue;
      }
      if (!response.ok) {
        const detail = await response.text();
        console.error(`Comma ingest ${kind} HTTP ${response.status}: ${detail}`);
        throw new Error(`Comma ingest ${kind} HTTP ${response.status}`);
      }
      const envelope = await response.json() as { ok: boolean; result: T };
      if (!envelope.ok) throw new Error(`Comma ingest ${kind} rejected the batch`);
      return envelope.result;
    }
  }
}
