import type { ChatSummary, ConversationId } from "@shared/types";
import { useQuery } from "convex/react";
import { createContext, useContext, useMemo } from "react";
import { conversationToChat, type ConvexConversation } from "@/lib/convex-adapters";
import { commaApi } from "@/lib/convex-api";
import { applyCopyOverlayToRow, useCopyOverlays } from "@/lib/copy-overlays";
import { shouldUseCopy, useCopyFollow } from "@/lib/copy-start";

/** The one conversation-list subscription, published by ChatDirectoryProvider in use-chats. */
export const ChatDirectoryContext = createContext<ChatSummary[] | null>(null);

export function useChatDirectory(): ChatSummary[] | null {
  return useContext(ChatDirectoryContext);
}

/**
 * A conversation from the directory when it lists it, then from the device copy when complete
 * (falling back to `getConversation` when missing/incomplete or when side-by-side detects a diff).
 * Returns undefined while loading, null when no such conversation exists.
 */
export function useConversation(conversationId: ConversationId | null): ChatSummary | null | undefined {
  const known = useChatDirectory()?.find((chat) => chat.conversationId === conversationId);
  const copyAnswer = useCopyFollow(conversationId && !known ? { ask: "conversation", conversationId } : null);
  const overlays = useCopyOverlays(conversationId !== null && !known);
  const rawCopyRow = copyAnswer?.complete ? (copyAnswer.value as ConvexConversation | null) : undefined;
  const copyRow = useMemo(() => applyCopyOverlayToRow(rawCopyRow, overlays), [rawCopyRow, overlays]);
  const fetched = useQuery(commaApi.getConversation, conversationId && !known ? { conversationId } : "skip");

  const useCopy = copyRow !== undefined && conversationId !== null && (fetched === undefined || shouldUseCopy({
    key: `conversation:${conversationId}`,
    conversationIds: [conversationId],
    copyValue: copyRow,
    liveValue: fetched,
  }));

  const activeRow = useCopy ? copyRow : fetched;
  const loaded = useMemo(() => (activeRow ? conversationToChat(activeRow) : activeRow), [activeRow]);

  if (!conversationId) return null;
  return known ?? loaded;
}
