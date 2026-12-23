import type { ChatSummary } from "@shared/types";

/**
 * The last conversation list this device saw, so a cold start paints real rows and
 * names before Convex answers (about 1.3 s on the tailnet). The live query replaces it.
 */
const KEY = "imsg.chatSnapshot.v1";
/** Whole opened conversations, saved by a cache removed in October. Nothing reads them. */
const RETIRED_KEYS = ["imsg.threadCache.v1"];
/** Each save rewrites about half a megabyte, and the list changes with every message. */
const SAVE_EVERY_MS = 60_000;
/** Bump on any ChatSummary shape change: a cold start renders these rows with the new code before Convex answers. */
const VERSION = 3;
export const SNAPSHOT_MAX = 300;

type Store = Pick<Storage, "getItem" | "setItem">;

export function webStore(): Storage | undefined {
  try {
    return typeof globalThis.localStorage === "undefined" ? undefined : globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function readChatSnapshot(store: Store | undefined): ChatSummary[] | null {
  if (!store) return null;
  try {
    const raw = store.getItem(KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || !("version" in parsed) || parsed.version !== VERSION
      || !("chats" in parsed) || !Array.isArray(parsed.chats)) return null;
    return parsed.chats as ChatSummary[];
  } catch {
    return null;
  }
}

export function writeChatSnapshot(store: Store | undefined, chats: readonly ChatSummary[]): void {
  if (!store) return;
  try {
    store.setItem(KEY, JSON.stringify({ version: VERSION, chats: chats.slice(0, SNAPSHOT_MAX) }));
  } catch {
    // Quota or private mode: the next cold start just waits for Convex.
  }
}

let latest: readonly ChatSummary[] | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let savedOnce = false;

function saveLatest(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  if (latest) writeChatSnapshot(webStore(), latest);
  latest = null;
}

/** Saves the first complete list at once, then at most once a minute and when the page is hidden. */
export function saveChatSnapshot(chats: readonly ChatSummary[]): void {
  latest = chats;
  if (!savedOnce) {
    savedOnce = true;
    for (const key of RETIRED_KEYS) webStore()?.removeItem(key);
    return saveLatest();
  }
  timer ??= setTimeout(saveLatest, SAVE_EVERY_MS);
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveLatest(); });
}

/**
 * The list while live pages are still arriving: every live row, then the snapshot's rows older than
 * the oldest live one. Without the tail, the first live page (25 rows) replaces up to 300 snapshot
 * rows and lens counts drop, then climb back page by page.
 */
export function bridgeSnapshot(live: readonly ChatSummary[], snapshot: readonly ChatSummary[]): ChatSummary[] {
  if (live.length === 0) return [...snapshot];
  const seen = new Set(live.map((chat) => chat.conversationId));
  const oldest = Math.min(...live.map((chat) => chat.lastMessage?.dateCreated ?? 0));
  return [...live, ...snapshot.filter((chat) => !seen.has(chat.conversationId) && (chat.lastMessage?.dateCreated ?? 0) < oldest)];
}
