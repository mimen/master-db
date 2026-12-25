import type { ConversationId } from "@shared/types";

import { api } from "@/lib/api";
import type { ChatInfoData } from "@/lib/chat-info-optimistic";

/** What Details shows for each conversation: the server's last answer, with the user's own changes on top. */
const shown = new Map<ConversationId, ChatInfoData>();
const listeners = new Map<ConversationId, Set<() => void>>();
/** When what is shown was asked for or changed. An answer asked for before that is out of date, however late it lands. */
const asOf = new Map<ConversationId, number>();
let clock = 0;

function show(conversationId: ConversationId, info: ChatInfoData, at: number): void {
  asOf.set(conversationId, at);
  shown.set(conversationId, info);
  for (const listener of listeners.get(conversationId) ?? []) listener();
}

export function chatInfoSnapshot(conversationId: ConversationId): ChatInfoData | null {
  return shown.get(conversationId) ?? null;
}

export function updateChatInfo(conversationId: ConversationId, updater: (current: ChatInfoData) => ChatInfoData, seed?: ChatInfoData): void {
  const current = shown.get(conversationId) ?? seed;
  if (current) show(conversationId, updater(current), ++clock);
}

export function refreshChatInfo(conversationId: ConversationId): void {
  const at = ++clock;
  api.chatInfo(conversationId).then((next) => {
    if (at > (asOf.get(conversationId) ?? 0)) show(conversationId, next, at);
  }).catch(() => undefined);
}

export function subscribeChatInfo(conversationId: ConversationId, listener: () => void): () => void {
  let current = listeners.get(conversationId);
  if (!current) listeners.set(conversationId, (current = new Set()));
  const first = current.size === 0;
  current.add(listener);
  if (first) refreshChatInfo(conversationId);
  return () => {
    current.delete(listener);
    if (current.size === 0) listeners.delete(conversationId);
  };
}
