import { io, type Socket } from "socket.io-client";
import type {
  BBAttributedBody,
  BBAttachment,
  BBChat,
  BBContact,
  BBEnvelope,
  BBMessage,
  BBScheduledMessage,
  BBServerInfo,
} from "./bb-types";
import {
  createdChatError,
  outboundAddressesError,
  selectCreatedChatMessage,
} from "./message-verification";
import { scheduledMessageRequest } from "./scheduled";

export type Result<T, E = string> = { ok: true; value: T } | { ok: false; error: E; unknown?: true };

/** Strip BlueBubbles credentials from URLs, error text, and server replies before logging. */
export function redactBlueBubblesSecret(text: string, password = ""): string {
  let sanitized = text.replace(
    /([?&](?:password|guid|token)=)[^&\s"'`,)]*/gi,
    "$1[REDACTED]",
  );
  if (password) {
    const variants = new Set([
      password,
      encodeURIComponent(password),
      new URLSearchParams({ p: password }).toString().slice(2),
    ]);
    for (const secret of variants) {
      if (secret) sanitized = sanitized.split(secret).join("[REDACTED]");
    }
  }
  return sanitized;
}

/** BlueBubbles' own reason for a failed download, e.g. "Attachment does not exist in disk!". */
export async function downloadFailureReason(res: Response): Promise<string> {
  const body = await res.text().catch(() => "");
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown }; message?: unknown };
    const message = parsed.error?.message ?? parsed.message;
    if (typeof message === "string" && message) {
      return `BlueBubbles ${res.status}: ${redactBlueBubblesSecret(message)}`;
    }
  } catch {
    // Non-JSON bodies fall through to the raw text.
  }
  return `BlueBubbles ${res.status}${body ? `: ${redactBlueBubblesSecret(body.slice(0, 200))}` : ""}`;
}

/**
 * Inbound events from BlueBubbles, normalized off the raw socket.io stream.
 * The four group-* socket events collapse into one `group-changed` because
 * every consumer treats them identically.
 */
export type BBEvent =
  | { kind: "new-message"; message: BBMessage }
  | { kind: "updated-message"; message: BBMessage }
  | { kind: "message-send-error"; message: BBMessage }
  | { kind: "chat-read-status-changed" }
  | { kind: "typing"; chatGuid: string; display: boolean }
  | { kind: "group-changed" }
  /** The socket (re)connected; events may have been missed while it was down. */
  | { kind: "stream-connected" };

export interface MessageQueryOptions {
  limit: number;
  offset: number;
  unreadInboundOnly?: boolean;
  text?: string;
  from?: "me" | "them";
  chatGuid?: string;
  rowidRange?: { after: number; through: number };
  highestRowid?: boolean;
  dateCreatedAfter?: number;
}

/**
 * The BlueBubbles seam: the single interface to BlueBubbles — REST operations
 * plus the inbound event stream. Two adapters implement it: the HTTP/socket.io
 * client in production and an in-memory fake in tests.
 */
export interface BlueBubbles {
  connect(): Promise<Result<BBServerInfo>>;
  readonly hasPrivateApi: boolean;
  readonly hasEmojiReactions: boolean;
  readonly isSocketConnected?: boolean;
  queryChats(limit?: number, offset?: number): Promise<Result<BBChat[]>>;
  chatMessages(
    chatGuid: string,
    options?: { limit?: number; before?: number; after?: number; sort?: "ASC" | "DESC" },
  ): Promise<Result<BBMessage[]>>;
  queryMessages(options: MessageQueryOptions): Promise<Result<BBMessage[]>>;
  messageWithReactions(messageGuid: string): Promise<Result<BBMessage[]>>;
  sendText(
    chatGuid: string,
    message: string,
    replyTo?: { guid: string; part: number },
    attributedBody?: BBAttributedBody,
    clientKey?: string,
  ): Promise<Result<BBMessage>>;
  sendAttachment(chatGuid: string, filename: string, bytes: Uint8Array): Promise<Result<BBMessage>>;
  react(
    chatGuid: string,
    messageGuid: string,
    reaction: string,
    partIndex?: number,
  ): Promise<Result<unknown>>;
  markRead(chatGuid: string): Promise<Result<unknown>>;
  setTyping(chatGuid: string, active: boolean): Promise<Result<unknown>>;
  unsend(messageGuid: string, partIndex?: number): Promise<Result<unknown>>;
  edit(messageGuid: string, editedMessage: string, partIndex?: number): Promise<Result<BBMessage>>;
  createChat(addresses: string[], message: string, service?: "iMessage" | "SMS"): Promise<Result<BBChat>>;
  sendAudio(chatGuid: string, filename: string, bytes: Uint8Array): Promise<Result<BBMessage>>;
  sendAttachmentWithCaption(
    chatGuid: string,
    filename: string,
    bytes: Uint8Array,
    caption?: string,
  ): Promise<Result<BBMessage>>;
  renameGroup(chatGuid: string, name: string): Promise<Result<unknown>>;
  addParticipant(chatGuid: string, address: string): Promise<Result<unknown>>;
  removeParticipant(chatGuid: string, address: string): Promise<Result<unknown>>;
  leaveGroup(chatGuid: string): Promise<Result<unknown>>;
  deleteChat(chatGuid: string): Promise<Result<unknown>>;
  deleteMessage(chatGuid: string, messageGuid: string): Promise<Result<unknown>>;
  contacts(): Promise<Result<BBContact[]>>;
  getChat(chatGuid: string): Promise<Result<BBChat>>;
  attachmentMeta(guid: string): Promise<Result<BBAttachment>>;
  downloadAttachment(guid: string): Promise<Response>;
  listScheduledMessages(): Promise<Result<BBScheduledMessage[]>>;
  createScheduledMessage(chatGuid: string, text: string, sendAt: number): Promise<Result<BBScheduledMessage>>;
  updateScheduledMessage(id: number, chatGuid: string, text: string, sendAt: number): Promise<Result<BBScheduledMessage>>;
  deleteScheduledMessage(id: number): Promise<Result<void>>;
  createFaceTimeLink(): Promise<Result<string>>;
  /** Subscribe to the inbound event stream; returns an unsubscribe function. */
  onEvent(cb: (event: BBEvent) => void): () => void;
}

/**
 * How long one slow send may hold the iMessage lane. BlueBubbles gives itself longer (20 minutes for an attachment, two
 * and a half for a new chat), but the lane runs one command at a time and a text behind it is given up after three.
 */
const SLOW_SEND_TIMEOUT_MS = 120_000;
/** BlueBubbles' errors for a send Messages took and BlueBubbles then didn't see in time. It may have been delivered. */
const HANDED_OVER = /not found (?:in database )?after \d+ seconds|Message send timeout|Failed to create new chat! Chat not found/;
/** A FaceTime link is made first and then texted under the default limit, so both fit in the time of one slow send. */
const FACETIME_LINK_TIMEOUT_MS = 90_000;

function tempGuid(): string {
  return `temp-${Math.random().toString(36).slice(2, 10)}`;
}

export class BlueBubblesClient implements BlueBubbles {
  private privateApi = false;
  private emojiReactions = false;
  private socket: Socket | null = null;
  private socketConnected = false;
  private listeners = new Set<(event: BBEvent) => void>();

  get isSocketConnected(): boolean {
    return this.socketConnected;
  }

  constructor(
    private baseUrl: string,
    private password: string,
  ) {}

  onEvent(cb: (event: BBEvent) => void): () => void {
    this.listeners.add(cb);
    // The socket.io connection is established lazily on the first subscription
    // and shared across all subscribers.
    if (!this.socket) this.startEvents();
    return () => {
      this.listeners.delete(cb);
      if (this.listeners.size === 0 && this.socket) {
        this.socket.disconnect();
        this.socket = null;
        this.socketConnected = false;
      }
    };
  }

  private emit(event: BBEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error("socket.io listener error:", redactBlueBubblesSecret(error instanceof Error ? error.message : String(error), this.password));
      }
    }
  }

  private static isValidMessage(payload: unknown): payload is BBMessage {
    return typeof payload === "object" && payload !== null && typeof (payload as { guid?: unknown }).guid === "string";
  }

  /** Opens the socket.io connection and translates raw events into BBEvent. */
  private startEvents(): void {
    this.socketConnected = false;
    const socket = io(this.baseUrl, {
      query: { guid: this.password, password: this.password },
      transports: ["websocket"],
      reconnection: true,
      reconnectionDelayMax: 30_000,
    });
    this.socket = socket;
    socket.on("connect", () => {
      this.socketConnected = true;
      console.log("socket.io connected to BlueBubbles");
      if (!this.privateApi) void this.connect();
      this.emit({ kind: "stream-connected" });
    });
    socket.on("disconnect", (reason: string) => {
      this.socketConnected = false;
      console.log(`socket.io disconnected: ${reason}`);
    });
    socket.on("connect_error", (err: Error) => {
      this.socketConnected = false;
      console.error("socket.io error:", redactBlueBubblesSecret(err.message, this.password));
    });
    socket.on("new-message", (payload: unknown) => {
      if (BlueBubblesClient.isValidMessage(payload)) this.emit({ kind: "new-message", message: payload });
    });
    socket.on("updated-message", (payload: unknown) => {
      if (BlueBubblesClient.isValidMessage(payload)) this.emit({ kind: "updated-message", message: payload });
    });
    socket.on("message-send-error", (payload: unknown) => {
      if (BlueBubblesClient.isValidMessage(payload)) this.emit({ kind: "message-send-error", message: payload });
    });
    socket.on("chat-read-status-changed", () => this.emit({ kind: "chat-read-status-changed" }));
    socket.on("typing-indicator", (payload: unknown) => {
      if (
        typeof payload === "object" &&
        payload !== null &&
        typeof (payload as { guid?: unknown }).guid === "string" &&
        typeof (payload as { display?: unknown }).display === "boolean"
      ) {
        const typing = payload as { display: boolean; guid: string };
        this.emit({ kind: "typing", chatGuid: typing.guid, display: typing.display });
      }
    });
    for (const event of ["group-name-change", "participant-added", "participant-removed", "participant-left", "group-icon-changed", "group-icon-removed"]) {
      socket.on(event, () => this.emit({ kind: "group-changed" }));
    }
  }

  /** Chat GUIDs contain ";" and must NOT be URL-encoded in paths (server 404s otherwise). */
  private url(path: string, params: Record<string, string> = {}): string {
    const qs = new URLSearchParams({ password: this.password, ...params });
    return `${this.baseUrl}${path}?${qs.toString()}`;
  }

  /**
   * Bun attaches the full request URL — including `?password=...` — as `err.path`
   * on network errors (`ConnectionRefused`, socket close, etc.). Rebuild every
   * transport error without query credentials so unhandled rejections and logs
   * can never write `BB_PASSWORD` to disk.
   */
  private sanitizeError(error: unknown, safePath: string): Error {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redactBlueBubblesSecret(rawMessage, this.password);
    if (error instanceof DOMException) {
      return new DOMException(message, error.name);
    }
    const sanitized = new Error(message) as Error & {
      code?: string;
      errno?: number;
      path?: string;
    };
    if (error instanceof Error && error.name && error.name !== "Error") {
      sanitized.name = error.name;
    }
    if (typeof error === "object" && error !== null) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === "string") {
        sanitized.code = redactBlueBubblesSecret(code, this.password);
      }
      const errno = (error as { errno?: unknown }).errno;
      if (typeof errno === "number") {
        sanitized.errno = errno;
      }
    }
    if (safePath) {
      sanitized.path = redactBlueBubblesSecret(`${this.baseUrl}${safePath}`, this.password);
    }
    return sanitized;
  }

  private async request(
    path: string,
    init: RequestInit = {},
    params: Record<string, string> = {},
    retryTransport = false,
    timeoutMs = 30_000,
  ): Promise<Response> {
    const url = this.url(path, params);
    const attemptSignal = () => {
      const timeout = AbortSignal.timeout(timeoutMs);
      return init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    };
    try {
      return await fetch(url, { ...init, signal: attemptSignal() });
    } catch (error) {
      if (!retryTransport || init.signal?.aborted) throw this.sanitizeError(error, path);
      const headers = new Headers(init.headers);
      // Bun can retain a poisoned pooled connection after BlueBubbles restarts.
      // Retry idempotent reads once on a fresh connection instead of requiring
      // the long-lived Comma server itself to be restarted.
      headers.set("Connection", "close");
      try {
        return await fetch(url, { ...init, headers, signal: attemptSignal() });
      } catch (retryError) {
        throw this.sanitizeError(retryError, path);
      }
    }
  }

  private async get<T>(path: string, params: Record<string, string> = {}, timeoutMs = 30_000): Promise<Result<T>> {
    return this.unwrap<T>(await this.request(path, {}, params, true, timeoutMs), false, path);
  }

  private async post<T>(path: string, body: unknown, retryTransport = false, signal?: AbortSignal, timeoutMs = 30_000): Promise<Result<T>> {
    const res = await this.request(
      path,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body === null ? undefined : JSON.stringify(body),
        signal,
      },
      {},
      retryTransport,
      timeoutMs,
    );
    // Non-idempotent writes must propagate post-200 read errors so callers classify them as unknown instead of failed.
    return this.unwrap<T>(res, !retryTransport, path);
  }

  private async put<T>(path: string, body: unknown, timeoutMs = 30_000): Promise<Result<T>> {
    const res = await this.request(
      path,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      {},
      false,
      timeoutMs,
    );
    return this.unwrap<T>(res, true, path);
  }

  private async delete<T>(path: string, timeoutMs = 30_000): Promise<Result<T>> {
    return this.unwrap<T>(await this.request(path, { method: "DELETE" }, {}, false, timeoutMs), true, path);
  }

  private async unwrap<T>(res: Response, propagateReadError = false, safePath = ""): Promise<Result<T>> {
    let envelope: BBEnvelope<T>;
    try {
      envelope = (await res.json()) as BBEnvelope<T>;
    } catch (error) {
      if (propagateReadError && res.ok) throw this.sanitizeError(error, safePath);
      return { ok: false, error: `non-JSON response (${res.status})` };
    }
    if (!envelope || typeof envelope !== "object") {
      if (propagateReadError && res.ok) throw this.sanitizeError(new Error(`invalid JSON envelope (${res.status})`), safePath);
      return { ok: false, error: `invalid JSON response (${res.status})` };
    }
    if (envelope.status !== 200) {
      const detail =
        typeof envelope.error === "object" && envelope.error !== null
          ? JSON.stringify(envelope.error)
          : String(envelope.error ?? envelope.message);
      return { ok: false, error: `${envelope.status}: ${redactBlueBubblesSecret(detail, this.password)}`, ...(HANDED_OVER.test(detail) ? { unknown: true as const } : {}) };
    }
    return { ok: true, value: envelope.data as T };
  }

  async connect(): Promise<Result<BBServerInfo>> {
    let info: Result<BBServerInfo>;
    try {
      info = await this.get<BBServerInfo>("/api/v1/server/info", {}, 10_000);
    } catch (error) {
      return {
        ok: false,
        error: redactBlueBubblesSecret(error instanceof Error ? error.message : String(error), this.password),
      };
    }
    if (info.ok) {
      this.privateApi = info.value.private_api === true;
      this.emojiReactions = info.value.custom_emoji_reactions === true;
    }
    return info;
  }

  get hasPrivateApi(): boolean {
    return this.privateApi;
  }

  get hasEmojiReactions(): boolean {
    return this.emojiReactions;
  }

  private sendMethod(): "private-api" | "apple-script" {
    return this.privateApi ? "private-api" : "apple-script";
  }

  queryChats(limit = 1000, offset = 0): Promise<Result<BBChat[]>> {
    return this.post<BBChat[]>("/api/v1/chat/query", {
      limit,
      offset,
      with: ["lastMessage", "sms"],
      sort: "lastmessage",
    }, true);
  }

  chatMessages(
    chatGuid: string,
    options: { limit?: number; before?: number; after?: number; sort?: "ASC" | "DESC" } = {},
  ): Promise<Result<BBMessage[]>> {
    const params: Record<string, string> = {
      limit: String(options.limit ?? 75),
      offset: "0",
      sort: options.sort ?? "DESC",
      with: "attachment,handle,message.attributedBody",
    };
    if (options.before) params.before = String(options.before);
    if (options.after) params.after = String(options.after);
    return this.get<BBMessage[]>(`/api/v1/chat/${chatGuid}/message`, params);
  }

  queryMessages(options: MessageQueryOptions): Promise<Result<BBMessage[]>> {
    const where: { statement: string; args: Record<string, string | number> }[] = [];
    if (options.text) {
      const needle = options.text.toLowerCase();
      where.push({
        statement: "(message.text LIKE :t ESCAPE '\\' OR instr(lower(CAST(message.attributedBody AS TEXT)), :n) > 0)",
        args: { t: `%${needle.replace(/[%_\\]/g, "\\$&")}%`, n: needle },
      });
    }
    if (options.from) {
      where.push({ statement: "message.is_from_me = :me", args: { me: options.from === "me" ? 1 : 0 } });
    }
    if (options.unreadInboundOnly) {
      where.push(
        { statement: "message.is_from_me = :inbound", args: { inbound: 0 } },
        { statement: "message.is_read = :unread", args: { unread: 0 } },
      );
    }
    if (options.highestRowid) {
      where.push({ statement: "message.ROWID = (SELECT MAX(message_id) FROM chat_message_join)", args: {} });
    }
    if (options.rowidRange) {
      where.push({ statement: "message.ROWID > :afterRowid AND message.ROWID <= :throughRowid",
        args: { afterRowid: options.rowidRange.after, throughRowid: options.rowidRange.through } });
    }
    return this.post<BBMessage[]>("/api/v1/message/query", {
      limit: options.limit,
      offset: options.offset,
      sort: "DESC",
      ...(options.dateCreatedAfter !== undefined ? { after: options.dateCreatedAfter } : {}),
      with: options.rowidRange || options.dateCreatedAfter !== undefined
        ? ["chat", "attachment", "handle", "message.attributedBody", "message.messageSummaryInfo"]
        : ["chat", "handle", "message.attributedBody"],
      ...(options.chatGuid ? { chatGuid: options.chatGuid } : {}),
      where,
    }, true);
  }

  async messageWithReactions(messageGuid: string): Promise<Result<BBMessage[]>> {
    const [message, reactions] = await Promise.all([
      this.get<BBMessage>(`/api/v1/message/${messageGuid}`, {
        with: "attachment,handle,chat,message.attributedBody",
      }),
      this.post<BBMessage[]>("/api/v1/message/query", {
        limit: 100,
        offset: 0,
        sort: "DESC",
        with: ["handle"],
        where: [
          {
            statement:
              "message.associatedMessageGuid = :guid OR message.associatedMessageGuid LIKE :partGuid",
            args: { guid: messageGuid, partGuid: `%/${messageGuid}` },
          },
        ],
      }, true),
    ]);
    if (!message.ok) return message;
    if (!reactions.ok) return reactions;
    return { ok: true, value: [message.value, ...reactions.value] };
  }

  sendText(
    chatGuid: string,
    message: string,
    replyTo?: { guid: string; part: number },
    attributedBody?: BBAttributedBody,
    clientKey?: string,
  ): Promise<Result<BBMessage>> {
    return this.post<BBMessage>("/api/v1/message/text", {
      chatGuid,
      tempGuid: clientKey ?? tempGuid(),
      method: attributedBody ? "private-api" : this.sendMethod(),
      message,
      selectedMessageGuid: replyTo?.guid,
      partIndex: replyTo?.part ?? 0,
      ...(attributedBody ? { attributedBody } : {}),
    }, false, clientKey ? AbortSignal.timeout(30_000) : undefined);
  }

  sendAttachment(
    chatGuid: string,
    filename: string,
    bytes: Uint8Array,
  ): Promise<Result<BBMessage>> {
    return this.sendAttachmentForm(chatGuid, filename, bytes, { isAudioMessage: "false" });
  }

  /** reaction: love|like|dislike|laugh|emphasize|question, or an emoji where hasEmojiReactions; "-"-prefixed to remove. Private API only. */
  react(chatGuid: string, messageGuid: string, reaction: string, partIndex = 0): Promise<Result<unknown>> {
    return this.post("/api/v1/message/react", {
      chatGuid,
      reaction,
      selectedMessageGuid: messageGuid,
      partIndex,
    });
  }

  /** Private API only. */
  markRead(chatGuid: string): Promise<Result<unknown>> {
    return this.post(`/api/v1/chat/${chatGuid}/read`, null);
  }

  /** Private API only. Shows/hides the typing indicator on the recipient's side. */
  setTyping(chatGuid: string, active: boolean): Promise<Result<unknown>> {
    if (active) return this.post(`/api/v1/chat/${chatGuid}/typing`, null);
    return this.delete(`/api/v1/chat/${chatGuid}/typing`);
  }

  /** Private API only. Apple allows unsend within ~2 minutes. */
  unsend(messageGuid: string, partIndex = 0): Promise<Result<unknown>> {
    return this.post(`/api/v1/message/${messageGuid}/unsend`, { partIndex });
  }

  /** Private API only. Apple allows edits within ~15 minutes. */
  edit(messageGuid: string, editedMessage: string, partIndex = 0): Promise<Result<BBMessage>> {
    return this.post<BBMessage>(`/api/v1/message/${messageGuid}/edit`, {
      editedMessage,
      backwardsCompatibilityMessage: `Edited: ${editedMessage}`,
      partIndex,
    });
  }

  async createChat(
    addresses: string[],
    message: string,
    service: "iMessage" | "SMS" = "iMessage",
  ): Promise<Result<BBChat>> {
    const addressesError = outboundAddressesError(addresses);
    if (addressesError) return { ok: false, error: addressesError };
    const clientGuid = tempGuid();
    const result = await this.post<BBChat>("/api/v1/chat/new", {
      addresses,
      message,
      tempGuid: clientGuid,
      // AppleScript can only create 1:1 chats on modern macOS — group
      // creation requires the private API. Use it whenever available.
      method: this.sendMethod(),
      service,
    }, false, undefined, SLOW_SEND_TIMEOUT_MS);
    if (!result.ok) return result;
    const sent = selectCreatedChatMessage(result.value, clientGuid, message);
    // BlueBubbles returned 200, so the message may already have gone out; flag unknown so callers never retry blindly.
    if (!sent) return { ok: false, error: "create-chat response did not include the exact sent message", unknown: true };
    const validationError = createdChatError(result.value, addresses, sent, service);
    if (validationError) return { ok: false, error: validationError, unknown: true };
    return { ok: true, value: { ...result.value, lastMessage: sent } };
  }

  private async sendAttachmentForm(
    chatGuid: string,
    filename: string,
    bytes: Uint8Array,
    extra: Record<string, string> = {},
  ): Promise<Result<BBMessage>> {
    const form = new FormData();
    form.append("chatGuid", chatGuid);
    form.append("tempGuid", tempGuid());
    form.append("name", filename);
    form.append("method", this.sendMethod());
    for (const [k, v] of Object.entries(extra)) form.append(k, v);
    form.append("attachment", new Blob([bytes.slice().buffer]), filename);
    const res = await this.request("/api/v1/message/attachment", { method: "POST", body: form }, {}, false, SLOW_SEND_TIMEOUT_MS);
    return this.unwrap<BBMessage>(res, true, "/api/v1/message/attachment");
  }

  sendAudio(chatGuid: string, filename: string, bytes: Uint8Array): Promise<Result<BBMessage>> {
    return this.sendAttachmentForm(chatGuid, filename, bytes, { isAudioMessage: "true" });
  }

  async sendAttachmentWithCaption(
    chatGuid: string,
    filename: string,
    bytes: Uint8Array,
    caption?: string,
  ): Promise<Result<BBMessage>> {
    // On the private API a caption rides as the subject; otherwise send it as a
    // follow-up text so the recipient still gets it.
    const extra: Record<string, string> = caption && this.hasPrivateApi ? { subject: caption } : {};
    const result = await this.sendAttachmentForm(chatGuid, filename, bytes, extra);
    if (result.ok && caption && !this.hasPrivateApi) {
      const captionResult = await this.sendText(chatGuid, caption);
      if (!captionResult.ok) console.warn(`bluebubbles: attachment sent to ${chatGuid} but caption failed: ${captionResult.error}`);
    }
    return result;
  }

  /** Group management — all private API only. */
  renameGroup(chatGuid: string, name: string): Promise<Result<unknown>> {
    return this.put(`/api/v1/chat/${chatGuid}`, { displayName: name });
  }

  addParticipant(chatGuid: string, address: string): Promise<Result<unknown>> {
    return this.post(`/api/v1/chat/${chatGuid}/participant/add`, { address });
  }

  removeParticipant(chatGuid: string, address: string): Promise<Result<unknown>> {
    return this.post(`/api/v1/chat/${chatGuid}/participant/remove`, { address });
  }

  leaveGroup(chatGuid: string): Promise<Result<unknown>> {
    return this.post(`/api/v1/chat/${chatGuid}/leave`, null);
  }

  deleteChat(chatGuid: string): Promise<Result<unknown>> {
    return this.delete(`/api/v1/chat/${chatGuid}`);
  }

  /** Private API. Removes the message locally ("Remove for you"), not for others. */
  deleteMessage(chatGuid: string, messageGuid: string): Promise<Result<unknown>> {
    return this.delete(`/api/v1/chat/${chatGuid}/${messageGuid}`);
  }

  contacts(): Promise<Result<BBContact[]>> {
    return this.get<BBContact[]>("/api/v1/contact", { extraProperties: "avatar" });
  }

  getChat(chatGuid: string): Promise<Result<BBChat>> {
    return this.get<BBChat>(`/api/v1/chat/${chatGuid}`, { with: "participants" });
  }

  attachmentMeta(guid: string): Promise<Result<BBAttachment>> {
    return this.get<BBAttachment>(`/api/v1/attachment/${guid}`);
  }

  downloadAttachment(guid: string): Promise<Response> {
    return this.request(`/api/v1/attachment/${guid}/download`, {}, {}, false, 30_000);
  }

  listScheduledMessages(): Promise<Result<BBScheduledMessage[]>> {
    return this.get<BBScheduledMessage[]>("/api/v1/message/schedule");
  }

  createScheduledMessage(
    chatGuid: string,
    text: string,
    sendAt: number,
  ): Promise<Result<BBScheduledMessage>> {
    return this.post<BBScheduledMessage>(
      "/api/v1/message/schedule",
      scheduledMessageRequest(chatGuid, text, sendAt, this.sendMethod()),
    );
  }

  async updateScheduledMessage(
    id: number,
    chatGuid: string,
    text: string,
    sendAt: number,
  ): Promise<Result<BBScheduledMessage>> {
    const updated = await this.put<BBScheduledMessage>(
      `/api/v1/message/schedule/${id}`,
      scheduledMessageRequest(chatGuid, text, sendAt, this.sendMethod()),
    );
    if (!updated.ok) return updated;
    // BlueBubbles 1.9.9's PUT response is a sparse update object without
    // status/error/sentAt. Re-read the row so the normalized client contract
    // always receives the persisted scheduler state. If this read fails after
    // PUT succeeded, the update already ran, so mark the outcome unknown.
    const reread = await this.get<BBScheduledMessage>(`/api/v1/message/schedule/${id}`);
    return reread.ok ? reread : { ok: false, error: reread.error, unknown: true };
  }

  deleteScheduledMessage(id: number): Promise<Result<void>> {
    return this.delete<void>(`/api/v1/message/schedule/${id}`);
  }

  async createFaceTimeLink(): Promise<Result<string>> {
    const result = await this.post<{ link: string }>("/api/v1/facetime/session", null, false, undefined, FACETIME_LINK_TIMEOUT_MS);
    return result.ok ? { ok: true, value: result.value.link } : result;
  }

}
