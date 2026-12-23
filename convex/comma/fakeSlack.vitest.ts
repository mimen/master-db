import { vi } from "vitest";

/**
 * A fake Slack Web API behind `fetch`, for Convex tests: it answers the methods Comma calls from the workspace it holds,
 * checks the bearer token, and records every call. The name has two dots, so Convex never deploys it.
 */

export const TEAM = { id: "T066U9Q8F99", name: "AUF" };
export const MILAD = "U066UCP4FS6";
export const TOKEN = "xoxp-fake-milad";

type Params = Record<string, string>;
type Handler = (params: Params, token: string | null) => Record<string, unknown>;

/** `image` is a picture the user set; without one the user has Slack's generated default. */
export type FakeUser = { id: string; name: string; email?: string; is_bot?: boolean; image?: string };
export type FakeMessage = {
  ts: string; user: string; text: string; thread_ts?: string; reply_count?: number; edited?: { ts: string }; subtype?: string;
  metadata?: { event_type: string; event_payload: Record<string, unknown> }; reactions?: { name: string; users: string[] }[];
  files?: Record<string, unknown>[];
};
export type FakeChannel = { id: string; type: "im" | "mpim" | "channel"; name?: string; user?: string; members?: string[]; messages: FakeMessage[] };

export class FakeSlack {
  readonly calls: { method: string; params: Params; token: string | null }[] = [];
  readonly users = new Map<string, FakeUser>([[MILAD, { id: MILAD, name: "Milad", email: "milad@auf.test" }]]);
  readonly channels = new Map<string, FakeChannel>();
  /** Items per page on every paged read, small enough that tests cross pages. */
  pageSize = 200;
  /** Methods that answer HTTP 429 once, with this Retry-After. */
  readonly rateLimitOnce = new Map<string, number>();
  /** Codes oauth.v2.access accepts, and the team each one installs into. */
  readonly codes = new Map<string, { team: typeof TEAM; user: string }>([["good-code", { team: TEAM, user: MILAD }]]);
  revoked = false;
  /** Each conversation's read marker, as conversations.mark last set it. */
  readonly marks = new Map<string, string>();
  /** Keeps message metadata on posts. Slack's handling of it on user-token posts is unconfirmed, so tests try both. */
  keepsMetadata = true;
  /** What files.slack.com serves, by URL. Any other URL, or a wrong token, gets Slack's sign-in page, as Slack answers. */
  readonly files = new Map<string, { bytes: Uint8Array<ArrayBuffer>; type: string }>();
  /** Files staged via files.getUploadURLExternal and POSTed to files.slack.com/upload/v1/<id>. */
  readonly uploadedFiles = new Map<string, {
    id: string;
    filename: string;
    length: number;
    uploaded?: { bytes: Uint8Array<ArrayBuffer>; contentType: string | null; hadAuth: boolean };
    raw?: Record<string, unknown>;
  }>();
  /** When true, files.completeUploadExternal omits `shares` so callers fall back to files.info. */
  omitCompleteShares = false;
  /** Optional hook to fail a specific external file upload POST. */
  failUpload?: (fileId: string, filename: string) => Response | Error | null;
  private nextFileSeq = 0;
  private clock = 1_800_000_000;

  /** A ts after every other this fake has made, as Slack's are. */
  nextTs(): string {
    this.clock += 1;
    return `${this.clock}.000100`;
  }

  /** The message at `ts` in `channel`, or an error answer. */
  private find(params: Params): { channel: FakeChannel; message: FakeMessage } | { error: string } {
    const channel = this.channels.get(params.channel ?? "");
    if (!channel) return { error: "channel_not_found" };
    const message = channel.messages.find((candidate) => candidate.ts === (params.ts ?? params.timestamp));
    return message ? { channel, message } : { error: "message_not_found" };
  }

  private readonly methods: Record<string, Handler> = {
    "oauth.v2.access": (params) => {
      const grant = this.codes.get(params.code ?? "");
      if (!grant || !params.client_secret) return { ok: false, error: "invalid_code" };
      return { ok: true, team: grant.team, authed_user: { id: grant.user, scope: "im:history", access_token: TOKEN, token_type: "user" } };
    },
    "auth.test": () => ({ ok: true, user_id: MILAD, team_id: TEAM.id, team: TEAM.name }),
    "auth.revoke": () => {
      this.revoked = true;
      return { ok: true, revoked: true };
    },
    "users.list": (params) => this.paged("members", [...this.users.values()].map(asUser), params),
    "users.info": (params) => {
      const user = this.users.get(params.user ?? "");
      return user ? { ok: true, user: asUser(user) } : { ok: false, error: "user_not_found" };
    },
    "users.conversations": (params) => this.paged("channels", [...this.channels.values()].map((channel) => ({
      id: channel.id, is_im: channel.type === "im", is_mpim: channel.type === "mpim", user: channel.user, name: channel.name,
    })), params),
    "conversations.info": (params) => {
      const channel = this.channels.get(params.channel ?? "");
      if (!channel) return { ok: false, error: "channel_not_found" };
      return { ok: true, channel: { id: channel.id, is_im: channel.type === "im", is_mpim: channel.type === "mpim", user: channel.user, name: channel.name } };
    },
    "conversations.members": (params) => ({ ok: true, members: this.channels.get(params.channel ?? "")?.members ?? [] }),
    "conversations.history": (params) => {
      const channel = this.channels.get(params.channel ?? "");
      if (!channel) return { ok: false, error: "channel_not_found" };
      const top = channel.messages.filter((message) => !message.thread_ts || message.thread_ts === message.ts || message.subtype === "thread_broadcast");
      return this.paged("messages", newestFirst(after(top, params.oldest)), params);
    },
    "conversations.replies": (params) => {
      const channel = this.channels.get(params.channel ?? "");
      if (!channel) return { ok: false, error: "channel_not_found" };
      const thread = channel.messages.filter((message) => message.ts === params.ts || message.thread_ts === params.ts);
      return this.paged("messages", after(thread, params.oldest).sort((a, b) => Number(a.ts) - Number(b.ts)), params);
    },
    "chat.postMessage": (params) => {
      const channel = this.channels.get(params.channel ?? "");
      if (!channel) return { ok: false, error: "channel_not_found" };
      const metadata = params.metadata && this.keepsMetadata ? JSON.parse(params.metadata) as FakeMessage["metadata"] : undefined;
      const message: FakeMessage = { ts: this.nextTs(), user: MILAD, text: params.text ?? "", ...(params.thread_ts ? { thread_ts: params.thread_ts } : {}), ...(metadata ? { metadata } : {}) };
      channel.messages.push(message);
      return { ok: true, channel: channel.id, ts: message.ts, message: { type: "message", ...message } };
    },
    "chat.update": (params) => {
      const found = this.find(params);
      if ("error" in found) return { ok: false, error: found.error };
      if (found.message.user !== MILAD) return { ok: false, error: "cant_update_message" };
      Object.assign(found.message, { text: params.text ?? "", edited: { ts: this.nextTs() } });
      return { ok: true, channel: found.channel.id, ts: found.message.ts, text: found.message.text };
    },
    "chat.delete": (params) => {
      const found = this.find(params);
      if ("error" in found) return { ok: false, error: found.error };
      if (found.message.user !== MILAD) return { ok: false, error: "cant_delete_message" };
      found.channel.messages.splice(found.channel.messages.indexOf(found.message), 1);
      return { ok: true, channel: found.channel.id, ts: found.message.ts };
    },
    "reactions.add": (params) => {
      const found = this.find(params);
      if ("error" in found) return { ok: false, error: found.error };
      const reactions = (found.message.reactions ??= []);
      const reaction = reactions.find((candidate) => candidate.name === params.name);
      if (reaction?.users.includes(MILAD)) return { ok: false, error: "already_reacted" };
      if (reaction) reaction.users.push(MILAD);
      else reactions.push({ name: params.name ?? "", users: [MILAD] });
      return { ok: true };
    },
    "reactions.remove": (params) => {
      const found = this.find(params);
      if ("error" in found) return { ok: false, error: found.error };
      const reaction = found.message.reactions?.find((candidate) => candidate.name === params.name && candidate.users.includes(MILAD));
      if (!reaction) return { ok: false, error: "no_reaction" };
      reaction.users = reaction.users.filter((user) => user !== MILAD);
      return { ok: true };
    },
    "conversations.mark": (params) => {
      if (!this.channels.has(params.channel ?? "")) return { ok: false, error: "channel_not_found" };
      this.marks.set(params.channel!, params.ts ?? "");
      return { ok: true };
    },
    "files.getUploadURLExternal": (params) => {
      const filename = params.filename;
      const length = Number(params.length);
      if (!filename || !Number.isInteger(length) || length <= 0) return { ok: false, error: "invalid_arguments" };
      const id = `F${++this.nextFileSeq}`;
      const upload_url = `https://files.slack.com/upload/v1/${id}`;
      this.uploadedFiles.set(id, { id, filename, length });
      return { ok: true, upload_url, file_id: id };
    },
    "files.completeUploadExternal": (params) => {
      const channel = this.channels.get(params.channel_id ?? "");
      if (!channel) return { ok: false, error: "channel_not_found" };
      let items: Array<{ id?: string; title?: string }>;
      try {
        items = JSON.parse(params.files ?? "[]") as Array<{ id?: string; title?: string }>;
      } catch {
        return { ok: false, error: "invalid_arguments" };
      }
      if (!Array.isArray(items) || items.length === 0) return { ok: false, error: "invalid_arguments" };
      const ts = this.nextTs();
      const scope = channel.type === "channel" ? "public" : "private";
      const shareEntry = { ts, ...(params.thread_ts ? { thread_ts: params.thread_ts } : {}) };
      const fullFiles: Record<string, unknown>[] = [];
      for (const item of items) {
        const entry = item.id ? this.uploadedFiles.get(item.id) : undefined;
        if (!entry?.uploaded) return { ok: false, error: "file_not_found" };
        const mimetype = entry.uploaded.contentType ?? "application/octet-stream";
        const url = `https://files.slack.com/files-pri/${TEAM.id}-${entry.id}/${entry.filename}`;
        this.files.set(url, { bytes: new Uint8Array(entry.uploaded.bytes), type: mimetype });
        const raw: Record<string, unknown> = {
          id: entry.id,
          name: entry.filename,
          title: item.title ?? entry.filename,
          mimetype,
          size: entry.uploaded.bytes.byteLength,
          url_private: url,
          shares: { [scope]: { [channel.id]: [shareEntry] } },
        };
        entry.raw = raw;
        fullFiles.push(raw);
      }
      channel.messages.push({
        ts,
        user: MILAD,
        text: params.initial_comment ?? "",
        subtype: "file_share",
        ...(params.thread_ts ? { thread_ts: params.thread_ts } : {}),
        files: fullFiles,
      });
      const files = this.omitCompleteShares
        ? fullFiles.map((file) => {
          const { shares: _shares, ...rest } = file;
          return rest;
        })
        : fullFiles;
      return { ok: true, files };
    },
    "files.info": (params) => {
      const entry = this.uploadedFiles.get(params.file ?? "");
      return entry?.raw ? { ok: true, file: entry.raw } : { ok: false, error: "file_not_found" };
    },
    "search.messages": (params) => {
      const from = /^from:<@(\w+)>/.exec(params.query ?? "")?.[1];
      const mentioned = /^<@(\w+)>/.exec(params.query ?? "")?.[1];
      const matches = [...this.channels.values()].flatMap((channel) => channel.messages
        .filter((message) => (from && message.user === from) || (mentioned && message.text.includes(`<@${mentioned}>`)))
        .map((message) => ({
          ts: message.ts, user: message.user, text: message.text,
          channel: { id: channel.id, is_im: channel.type === "im", is_mpim: channel.type === "mpim" },
          permalink: `https://umbrellafriends.slack.com/archives/${channel.id}/p${message.ts.replace(".", "")}${
            message.thread_ts && message.thread_ts !== message.ts ? `?thread_ts=${message.thread_ts}&cid=${channel.id}` : ""}`,
        })));
      return { ok: true, messages: { matches, paging: { pages: 1 } } };
    },
  };

  private paged(key: string, items: unknown[], params: Params): Record<string, unknown> {
    const start = Number(params.cursor || 0);
    const end = start + this.pageSize;
    return { ok: true, [key]: items.slice(start, end), response_metadata: { next_cursor: end < items.length ? String(end) : "" } };
  }

  /** Adds a conversation to the workspace. */
  channel(channel: Omit<FakeChannel, "messages"> & { messages?: FakeMessage[] }): FakeChannel {
    const full = { messages: [], ...channel };
    this.channels.set(channel.id, full);
    return full;
  }

  /** Adds or replaces a method's answer. */
  on(method: string, handler: Handler): this {
    this.methods[method] = handler;
    return this;
  }

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.host === "files.slack.com") {
      if ((init?.method ?? "GET").toUpperCase() === "POST" && url.pathname.startsWith("/upload/v1/")) {
        return await this.upload(url, init);
      }
      return this.download(url, new Headers(init?.headers).get("Authorization"));
    }
    if (url.host !== "slack.com") throw new Error(`FakeSlack: unexpected fetch to ${url.href}`);
    const method = url.pathname.replace(/^\/api\//, "");
    const params = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
    const auth = new Headers(init?.headers).get("Authorization");
    const token = auth?.startsWith("Bearer ") ? auth.slice("Bearer ".length) : null;
    this.calls.push({ method, params, token });
    const handler = this.methods[method];
    if (!handler) return Response.json({ ok: false, error: "unknown_method" });
    const retryAfter = this.rateLimitOnce.get(method);
    if (retryAfter !== undefined) {
      this.rateLimitOnce.delete(method);
      return new Response(null, { status: 429, headers: { "Retry-After": String(retryAfter) } });
    }
    if (method !== "oauth.v2.access" && token !== TOKEN) return Response.json({ ok: false, error: "invalid_auth" });
    return Response.json(handler(params, token));
  };

  /** Adds a file at `https://files.slack.com/files-pri/<id>/<name>`, and returns the file object a message carries. */
  file(id: string, name: string, type: string, bytes: number, fields: Record<string, unknown> = {}): { url_private: string } & Record<string, unknown> {
    const url = `https://files.slack.com/files-pri/${TEAM.id}-${id}/${name}`;
    this.files.set(url, { bytes: new Uint8Array(bytes).fill(1), type });
    return { id, name, mimetype: type, size: bytes, url_private: url, ...fields };
  }

  private async upload(url: URL, init?: RequestInit): Promise<Response> {
    const fileId = url.pathname.slice("/upload/v1/".length);
    const headers = new Headers(init?.headers);
    const auth = headers.get("Authorization");
    this.calls.push({ method: "files.upload", params: { file_id: fileId, url: url.href }, token: auth?.replace(/^Bearer /, "") ?? null });
    const entry = this.uploadedFiles.get(fileId);
    if (!entry) return new Response("not found", { status: 404 });
    const forced = this.failUpload?.(fileId, entry.filename);
    if (forced instanceof Error) throw forced;
    if (forced instanceof Response) return forced;
    const raw = init?.body instanceof Blob
      ? new Uint8Array(await init.body.arrayBuffer())
      : init?.body instanceof ArrayBuffer
        ? new Uint8Array(init.body)
        : ArrayBuffer.isView(init?.body)
          ? new Uint8Array(init.body.buffer, init.body.byteOffset, init.body.byteLength)
          : new TextEncoder().encode(String(init?.body ?? ""));
    const bytes = new Uint8Array(new ArrayBuffer(raw.byteLength));
    bytes.set(raw);
    entry.uploaded = { bytes, contentType: headers.get("Content-Type"), hadAuth: auth !== null };
    return new Response(`OK - ${bytes.byteLength}`, { status: 200 });
  }

  private download(url: URL, auth: string | null): Response {
    this.calls.push({ method: "files", params: { url: url.href }, token: auth?.replace(/^Bearer /, "") ?? null });
    const file = this.files.get(url.href);
    if (!file || auth !== `Bearer ${TOKEN}`) return new Response("<html>Sign in to Slack</html>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
    return new Response(file.bytes, { headers: { "Content-Type": file.type, "Content-Length": String(file.bytes.length) } });
  }

  install(): this {
    vi.stubGlobal("fetch", this.fetch);
    return this;
  }
}

/** The env a connected Comma deployment has. */
export function stubSlackEnv(): void {
  vi.stubEnv("CONVEX_SITE_URL", "https://comma.test");
  vi.stubEnv("SLACK_CLIENT_ID", "client-id");
  vi.stubEnv("SLACK_CLIENT_SECRET", "client-secret");
  vi.stubEnv("SLACK_SIGNING_SECRET", "signing-secret");
  vi.stubEnv("COMMA_TOKEN_KEY", `1:${btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))}`);
}

const DEFAULT_AVATAR = "https://secure.gravatar.com/avatar/0.jpg?s=192&d=https%3A%2F%2Fa.slack-edge.com%2Fava_0001-192.png";
const asUser = (user: FakeUser) => ({ id: user.id, name: user.name.toLowerCase(), is_bot: user.is_bot ?? false, profile: {
  display_name: user.name, ...(user.email ? { email: user.email } : {}),
  is_custom_image: Boolean(user.image), image_72: user.image ?? DEFAULT_AVATAR, image_192: user.image ?? DEFAULT_AVATAR,
} });
const after = (messages: FakeMessage[], oldest?: string) => (oldest ? messages.filter((message) => Number(message.ts) > Number(oldest)) : messages);
const newestFirst = (messages: FakeMessage[]) => [...messages].sort((a, b) => Number(b.ts) - Number(a.ts));

/** An Events API delivery, signed as Slack signs it. */
export async function signedEvent(payload: object, { secret = "signing-secret", at = Math.floor(Date.now() / 1000) } = {}): Promise<RequestInit> {
  const body = JSON.stringify(payload);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`v0:${at}:${body}`)));
  const signature = `v0=${Array.from(mac, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  return { method: "POST", body, headers: { "Content-Type": "application/json", "X-Slack-Request-Timestamp": String(at), "X-Slack-Signature": signature } };
}

/** An event_callback around one event. */
export function eventCallback<E extends object>(eventId: string, event: E) {
  return { type: "event_callback", team_id: TEAM.id, api_app_id: "A0COMMA", event_id: eventId, event_time: 1, event };
}
