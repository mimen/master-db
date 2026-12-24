import type { ChatSummary } from "@shared/types";

/**
 * Legacy plaintext snapshot helpers. On web, plaintext conversation previews are no longer persisted to
 * localStorage (the encrypted device copy replaces them); `saveChatSnapshot` only scrubs retired keys.
 */
const KEY = "imsg.chatSnapshot.v1";
/** Whole opened conversations, saved by a cache removed in October. Nothing reads them. */
const RETIRED_KEYS = ["imsg.threadCache.v1"];
/** Bump on any ChatSummary shape change: a cold start renders these rows with the new code before Convex answers. */
const VERSION = 3;
export const SNAPSHOT_MAX = 300;

type Store = Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>;

/** Removes any plaintext list or thread cache left in localStorage by an older build. */
export function clearPlaintextSnapshots(store: Store | undefined = webStore()): void {
  if (!store?.removeItem) return;
  try {
    store.removeItem(KEY);
    for (const key of RETIRED_KEYS) store.removeItem(key);
  } catch {
    // Ignore restricted storage.
  }
}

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

let scrubbed = false;

/** Scrubs any legacy plaintext list or thread cache; never writes plaintext message previews to localStorage. */
export function saveChatSnapshot(_chats: readonly ChatSummary[]): void {
  if (scrubbed) return;
  scrubbed = true;
  clearPlaintextSnapshots();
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
