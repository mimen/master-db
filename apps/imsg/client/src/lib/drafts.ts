import AsyncStorage from "@react-native-async-storage/async-storage";
import type { ConversationId } from "@shared/types";

/**
 * Per-conversation draft text. Kept in memory for instant read/write and mirrored to
 * AsyncStorage so drafts survive a reload. Also records the last text Convex confirmed so a
 * draft edited or cleared on another device (or by an agent) is not overwritten by stale cache.
 */
const memory = new Map<ConversationId, string>();
const confirmed = new Map<ConversationId, string>();
let hydration: Promise<void> | undefined;
let open = false;
const touched = new Set<ConversationId>();
const listeners = new Set<(conversationId: ConversationId, text: string) => void>();
// v1 was keyed by chat GUID; v2 entries are plain strings (legacy) or `{ text, confirmed? }`.
const KEY = "imsg.drafts.v2";

type DraftStore = Pick<typeof AsyncStorage, "getItem" | "setItem">;
let sealed: Promise<DraftStore> | null = null;

/** On web drafts are sealed under the Mac shell's key (lazy chunk so first-visit JS stays flat). */
function draftStore(): Promise<DraftStore> {
  if (typeof document === "undefined") return Promise.resolve(AsyncStorage);
  return sealed ??= import("./sealed-items").then(({ sealedItems }) => sealedItems(AsyncStorage));
}

export function hydrateDrafts(): Promise<void> {
  return hydration ??= (async () => {
    try {
      const store = await draftStore();
      const raw = await store.getItem(KEY);
      const stored: unknown = raw ? JSON.parse(raw) : null;
      if (stored && typeof stored === "object") {
        for (const [id, entry] of Object.entries(stored)) {
          const conversationId = id as ConversationId;
          if (touched.has(conversationId)) continue;
          if (typeof entry === "string") memory.set(conversationId, entry);
          else if (entry && typeof entry === "object") {
            const { text, confirmed: synced } = entry as { text?: unknown; confirmed?: unknown };
            if (typeof text === "string") memory.set(conversationId, text);
            if (typeof synced === "string") confirmed.set(conversationId, synced);
          }
        }
      }
    } catch {
      // Storage unavailable, drafts remain in memory this session.
    }
    open = true;
  })();
}

/** Whether the stored drafts have been read. Until then `getDraft` knows only what this page wrote. */
export function draftsOpen(): boolean {
  return open;
}

/** The draft as it was stored, or nothing once this page has changed it. */
export function storedDraft(conversationId: ConversationId): string {
  return touched.has(conversationId) ? "" : getDraft(conversationId);
}

export function getDraft(conversationId: ConversationId): string {
  return memory.get(conversationId) ?? "";
}

export function getConfirmedDraft(conversationId: ConversationId): string | undefined {
  return confirmed.get(conversationId);
}

let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushSeq = 0;
function scheduleFlush(): void {
  if (flushTimer) clearTimeout(flushTimer);
  const seq = ++flushSeq;
  flushTimer = setTimeout(() => void hydrateDrafts().then(() => {
    if (seq !== flushSeq) return;
    const payload: Record<string, { text: string; confirmed?: string }> = {};
    for (const [id, text] of memory) {
      const synced = confirmed.get(id);
      payload[id] = synced !== undefined ? { text, confirmed: synced } : { text };
    }
    return draftStore().then((store) => seq === flushSeq ? store.setItem(KEY, JSON.stringify(payload)) : undefined);
  }).catch(() => undefined), 400);
}

function setMap(map: Map<ConversationId, string>, id: ConversationId, text: string): void {
  if (text.trim()) map.set(id, text);
  else map.delete(id);
}

/** Records that Convex has confirmed `text` for this conversation, even if the composer already unmounted. */
export function confirmDraft(conversationId: ConversationId, text: string): void {
  setMap(confirmed, conversationId, text);
  scheduleFlush();
}

export function setDraft(conversationId: ConversationId, text: string, source: "local" | "remote" = "local"): void {
  touched.add(conversationId);
  setMap(memory, conversationId, text);
  if (source === "remote") setMap(confirmed, conversationId, text);
  scheduleFlush();
  if (source === "local") for (const listener of listeners) listener(conversationId, text);
}

export function subscribeDrafts(listener: (conversationId: ConversationId, text: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
