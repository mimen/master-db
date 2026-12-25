import { createHash } from "node:crypto";
import type { BBChat, BBMessage } from "../bb-types";
import type { BlueBubbles, Result } from "../bluebubbles";
import type { OverlayDb } from "../db";
import { mapChat, type MappedChat } from "../map";
import type { NameSource } from "../name-resolver";
import type { AttachmentRow, ConvexIngest, MessageRow } from "./convex-ingest";
import { sourceVersion, toAttachmentRows, toConversationInputs, toMessageRow } from "./mapper";
import { PresenceBridge } from "./presence";
import { RetryWork } from "./retry";

export function bbValue<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`BlueBubbles: ${result.error}`);
  return result.value;
}

/** Reconcile's rescan window, and how often the bridge posts every row again whether it changed or not. */
export const RESCAN_MS = 24 * 60 * 60_000;

export function batches<T>(rows: T[]): T[][] {
  const parts: T[][] = [];
  for (let i = 0; i < rows.length; i += 200) parts.push(rows.slice(i, i + 200));
  return parts;
}

export function mergeMessage(base: BBMessage | undefined, overlay: BBMessage): BBMessage {
  if (!base) return overlay;
  const merged = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(overlay) as [keyof BBMessage, unknown][]) {
    if (value === undefined || value === null) continue;
    if ((key === "attachments" || key === "chats") && Array.isArray(value) && value.length === 0) {
      const prior = base[key];
      if (Array.isArray(prior) && prior.length > 0) continue;
    }
    if (key === "text" && value === "" && !overlay.dateEdited && !overlay.dateRetracted && base.text) {
      continue;
    }
    merged[key] = value;
  }
  return merged as unknown as BBMessage;
}

const CONFIRMED_404 = /^(?:404:|non-JSON response \(404\))/;

export class MessageWriter {
  readonly conversationIds = new Map<string, MessageRow["conversationId"]>();
  private chats = new Map<string, BBChat>();
  private outboxClientKeys = new Set<string>();
  private latestInboundAt = new Map<string, number>();
  private chatsWarmed = false;
  private warming: Promise<void> | null = null;
  private warmed!: () => void;
  private readonly firstRefresh = new Promise<void>((resolve) => { this.warmed = resolve; });

  /** True when any sibling chat has observed an inbound message newer than `at` (C7). */
  hasInboundAfter(chatGuids: readonly string[], at: number): boolean {
    return chatGuids.some((guid) => (this.latestInboundAt.get(guid) ?? -Infinity) > at);
  }

  private noteInbound(chatGuid: string, dateCreated: number): void {
    const prev = this.latestInboundAt.get(chatGuid) ?? -Infinity;
    if (dateCreated > prev) this.latestInboundAt.set(chatGuid, dateCreated);
  }

  rememberOutboxSend(clientKey: string): void {
    this.outboxClientKeys.add(clientKey);
    this.deps.db.rememberOutboxSend(clientKey, (this.deps.now ?? Date.now)());
    if (this.outboxClientKeys.size > 1000) {
      const oldest = this.outboxClientKeys.values().next().value;
      if (oldest !== undefined) this.outboxClientKeys.delete(oldest);
    }
  }

  /** Every service chat mirrored into the same Convex conversation as `chatGuid`, itself included. */
  siblingGuids(chatGuid: string): string[] {
    const id = this.conversationIds.get(chatGuid);
    if (!id) return [chatGuid];
    return [...this.conversationIds].filter(([, other]) => other === id).map(([guid]) => guid);
  }

  /** `chatGuid`'s conversation as its primary service chat maps, named through `names`. */
  conversation(chatGuid: string, names: NameSource): MappedChat | undefined {
    const primary = toConversationInputs([...this.chats.values()])
      .find((row) => row.chats.some((chat) => chat.chatGuid === chatGuid))?.chats[0]?.chatGuid;
    const chat = primary ? this.chats.get(primary) : undefined;
    return chat ? mapChat(chat, names) : undefined;
  }

  private serial: Promise<unknown> = Promise.resolve();

  constructor(readonly deps: {
    bb: BlueBubbles;
    db: OverlayDb;
    ingest: Pick<ConvexIngest, "post">;
    now?: () => number;
  }) {}

  /** Set by the bridge so every mirrored attachment reaches the media upload queue. */
  onAttachments: ((rows: AttachmentRow[], createdAt: number) => void) | null = null;
  onChats: ((chats: BBChat[]) => void) | null = null;

  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.serial.then(work, work);
    this.serial = next;
    // Callers own retry; a failed run must not leave an unhandled rejection.
    void next.catch(() => {});
    return next;
  }

  async refreshChats(): Promise<void> {
    const chats = new Map<string, BBChat>();
    for (let offset = 0; ; offset += 1000) {
      const page = bbValue(await this.deps.bb.queryChats(1000, offset));
      for (const chat of page) {
        chats.set(chat.guid, chat);
        if (chat.lastMessage && !chat.lastMessage.isFromMe && chat.lastMessage.dateCreated) {
          this.noteInbound(chat.guid, chat.lastMessage.dateCreated);
        }
      }
      if (page.length < 1000) break;
    }
    this.chats = chats;
    await this.upsertChats();
    this.chatsWarmed = true;
    this.warmed();
  }

  /**
   * Resolves once the chat directory and inbound timestamps have loaded, whoever loads them. The startup reconcile
   * loads them first and then holds the writer for its whole rescan, so this doesn't wait its turn behind that.
   */
  async ensureChatsWarmed(): Promise<void> {
    if (this.chatsWarmed) return;
    this.warming ??= this.exclusive(async () => {
      if (!this.chatsWarmed) await this.refreshChats();
    }).finally(() => {
      this.warming = null;
    });
    await Promise.race([this.firstRefresh, this.warming]);
  }

  /**
   * What Convex accepted, so a row goes again only when it changed: each conversation row as posted, by key, and
   * each message's version, by guid. Reconcile re-reads every chat and the last day of messages every two minutes,
   * and almost all of it is unchanged.
   */
  private postedChats = new Map<string, string>();
  private postedVersions = new Map<string, number>();
  private postedSince = 0;

  /**
   * Forgets what Convex accepted once per RESCAN_MS, and on restart, so every row is posted again. That restores a
   * row deleted in Convex and refreshes the chat ids a server-side merge (mergeDuplicateConversations) moved;
   * a message posted under the moved id gets a new version from its new conversationId and moves with it.
   */
  private forgetPostedDaily(): void {
    const now = (this.deps.now ?? Date.now)();
    if (now - this.postedSince < RESCAN_MS) return;
    this.postedChats.clear();
    this.postedVersions.clear();
    this.postedSince = now;
  }

  private async upsertChats(): Promise<void> {
    this.forgetPostedDaily();
    const changed = toConversationInputs([...this.chats.values()])
      .map((row) => ({ row, json: JSON.stringify(row) }))
      .filter(({ row, json }) => this.postedChats.get(row.conversationKey) !== json ||
        row.chats.some((chat) => !this.conversationIds.has(chat.chatGuid)));
    for (const batch of batches(changed)) {
      const resolved = await this.deps.ingest.post("conversations", { conversations: batch.map(({ row }) => row) });
      for (const [guid, id] of Object.entries(resolved)) this.conversationIds.set(guid, id);
      for (const { row, json } of batch) this.postedChats.set(row.conversationKey, json);
    }
    this.onChats?.([...this.chats.values()]);
  }

  async ensureChat(chatGuid: string): Promise<void> {
    if (this.conversationIds.has(chatGuid)) return;
    this.chats.set(chatGuid, bbValue(await this.deps.bb.getChat(chatGuid)));
    await this.upsertChats();
  }

  /** Why BlueBubbles could not read a chat the directory lacks, or null once its conversation is known. */
  private async readChat(chatGuid: string): Promise<string | null> {
    let fetched: Result<BBChat>;
    try {
      fetched = await this.deps.bb.getChat(chatGuid);
    } catch (error) {
      return String(error);
    }
    if (!fetched.ok) return fetched.error;
    this.chats.set(chatGuid, fetched.value);
    await this.upsertChats();
    return this.conversationIds.has(chatGuid) ? null : `Unresolved conversation ${chatGuid}`;
  }

  /** Posts messages as postReadable does, and throws when a chat could not be read. */
  async postMessages(raw: BBMessage[]): Promise<MessageRow[]> {
    const { rows, held } = await this.postReadable(raw);
    const [reason] = held.values();
    if (reason !== undefined) throw new Error(`BlueBubbles: ${reason}`);
    return rows;
  }

  /**
   * Posts each message whose version Convex has not accepted yet, with its attachments, and returns those rows. One
   * chat BlueBubbles can't read holds back only its own messages: `held` has why, by message guid, for the caller to
   * post again.
   */
  async postReadable(raw: BBMessage[]): Promise<{ rows: MessageRow[]; held: Map<string, string> }> {
    this.forgetPostedDaily();
    const messages: MessageRow[] = [];
    const attachments: AttachmentRow[] = [];
    const held = new Map<string, string>();
    const unreadableChats = new Map<string, string>();
    for (const message of raw) {
      const base = sourceVersion(message);
      const chatGuid = message.chats?.[0]?.guid;
      if (!chatGuid) {
        console.warn(`comma bridge: skipping orphan ${message.guid}`);
        continue;
      }
      if (!this.conversationIds.has(chatGuid)) {
        const unreadable = unreadableChats.get(chatGuid) ?? await this.readChat(chatGuid);
        if (unreadable !== null) {
          unreadableChats.set(chatGuid, unreadable);
          // Only a confirmed BlueBubbles 404 (e.g. a deleted or participant-less chat) skips a message; any other error may pass.
          const gone = CONFIRMED_404.test(unreadable);
          console.warn(`comma bridge: ${gone ? "skipping" : "holding"} ${message.guid} for ${gone ? "missing" : "unreadable"} chat ${chatGuid}: ${unreadable}`);
          if (!gone) held.set(message.guid, unreadable);
          continue;
        }
      }
      const id = this.conversationIds.get(chatGuid)!;
      const row = toMessageRow(message, id, 0);
      if (!row.isFromMe && !row.isGroupEvent && !row.retracted && row.dateCreated > 0) {
        this.noteInbound(chatGuid, row.dateCreated);
      }
      // Match echoes against both memory and SQLite so sends still correlate after a Mini restart.
      if (message.tempGuid && (this.outboxClientKeys.has(message.tempGuid) || this.deps.db.hasOutboxSend(message.tempGuid))) {
        row.clientKey = message.tempGuid;
      }
      const files = toAttachmentRows(message, id, 0);
      const fingerprint = createHash("sha256").update(JSON.stringify({ row, files })).digest("hex");
      const version = this.deps.db.bridgeVersion(message.guid, fingerprint, base);
      if (this.postedVersions.get(message.guid) === version) continue;
      messages.push({ ...row, sourceVersion: version });
      attachments.push(...files.map((file) => ({ ...file, sourceVersion: version })));
    }
    for (const batch of batches(messages)) await this.deps.ingest.post("messages", { messages: batch });
    for (const batch of batches(attachments)) await this.deps.ingest.post("attachments", { attachments: batch });
    for (const row of messages) this.postedVersions.set(row.guid, row.sourceVersion);
    if (attachments.length) this.onAttachments?.(attachments, Date.now());
    return { rows: messages, held };
  }
}

/** Reads of a live message before it is dropped. RetryWork's backoff spreads them over about half a minute. */
const UNREADABLE_READS = 6;

export class LiveBridge {
  private messages = new Map<string, BBMessage>();
  private unreadable = new Map<string, number>();
  readonly presence: PresenceBridge;
  private refreshRevision = 1;
  private refreshedRevision = 0;
  private unsubscribe: () => void;
  private work: RetryWork;
  lastEventAt: number | null = null;

  constructor(readonly writer: MessageWriter, private now = Date.now, onMessages?: (rows: MessageRow[]) => void) {
    this.presence = new PresenceBridge(writer, now);
    this.work = new RetryWork("live", () => writer.exclusive(async () => {
      const revision = this.refreshRevision;
      if (revision !== this.refreshedRevision) {
        await writer.refreshChats();
        this.refreshedRevision = revision;
      }
      const read: BBMessage[] = [];
      const hydrated: BBMessage[] = [];
      const unread: string[] = [];
      for (const message of [...this.messages.values()]) {
        let fetched: BBMessage | undefined;
        try {
          fetched = bbValue(await writer.deps.bb.messageWithReactions(message.guid)).find((row) => row.guid === message.guid);
        } catch (error) {
          console.warn(`comma bridge live: reading ${message.guid}: ${String(error)}`);
        }
        if (fetched) {
          read.push(message);
          hydrated.push(mergeMessage(fetched, message));
        } else if (this.readAgain(message)) unread.push(message.guid);
      }
      const { rows, held } = await writer.postReadable(hydrated);
      const landed = read.filter((message) => !held.has(message.guid));
      if (landed.length) await writer.deps.ingest.post("sync", { key: "continuous", lastEventAt: this.lastEventAt ?? undefined });
      onMessages?.(rows);
      for (const message of landed) {
        this.unreadable.delete(message.guid);
        if (this.messages.get(message.guid) === message) this.messages.delete(message.guid);
      }
      for (const message of read) if (held.has(message.guid) && this.readAgain(message)) unread.push(message.guid);
      if (unread.length) throw new Error(`Messages not yet readable: ${unread.join(", ")}`);
    }));
    this.unsubscribe = writer.deps.bb.onEvent((event) => {
      this.presence.observe(event);
      if (event.kind === "new-message" || event.kind === "updated-message" || event.kind === "message-send-error") {
        const message = event.kind === "message-send-error"
          ? { ...event.message, error: event.message.error || 1 } : event.message;
        if (event.kind === "message-send-error") console.error(`comma bridge send error: ${message.guid}, ${message.error}`);
        this.lastEventAt = this.now();
        this.messages.set(message.guid, mergeMessage(this.messages.get(message.guid), message));
        this.work.request(100);
      } else if (event.kind === "group-changed" || event.kind === "stream-connected") {
        this.lastEventAt = this.now();
        this.refreshRevision++;
        this.work.request(100);
      }
    });
    this.work.request();
  }

  /**
   * Whether a message BlueBubbles could not read yet, or whose chat it could not, stays queued. It never holds up the
   * rest. One dropped here is still ahead of reconcile's cursor or inside its rescan, so reconcile posts it later.
   */
  private readAgain(message: BBMessage): boolean {
    const reads = (this.unreadable.get(message.guid) ?? 0) + 1;
    if (reads < UNREADABLE_READS) {
      this.unreadable.set(message.guid, reads);
      return true;
    }
    console.error(`comma bridge live: dropping ${message.guid}, unreadable after ${reads} reads`);
    this.unreadable.delete(message.guid);
    if (this.messages.get(message.guid) === message) this.messages.delete(message.guid);
    return false;
  }

  get pending(): number { return this.messages.size + this.work.pending + this.presence.pending; }
  async flush(): Promise<void> { await this.work.flush(); await this.presence.flush(); }
  stop(): void { this.unsubscribe(); this.work.stop(); this.presence.stop(); }
}
