import { usePaginatedQuery, useQuery } from "convex/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { mergeConvexMessages, messageToMessage } from "@/lib/convex-adapters";
import { commaApi } from "@/lib/convex-api";
import { messageWindow } from "@/lib/history-api";
import { pendingSends, usePendingSends } from "@/lib/pending-sends";
import { reconcileWindow, sortThread, hideSelfEchoes } from "@/lib/message-window";
import { afterPaint } from "@/lib/after-paint";
import { markOpenRendered } from "@/lib/open-timing";
import { applyPendingEdits, retirePendingEdits, type PendingEdit, type PendingEdits } from "@/lib/pending-edits";
import { isPendingGuid } from "@shared/pending-send";
import type { ConversationId, Message } from "@shared/types";
import { useConversation } from "./use-chat-directory";
import { useMessageWindow } from "./use-message-window";

export interface JumpTarget {
  guid: string;
  dateCreated: number;
}

export interface UseMessagesResult {
  /** Ascending by date. */
  messages: Message[];
  loading: boolean;
  /** The opening fetch failed and there is nothing cached to show. */
  failed: boolean;
  retry: () => void;
  hasMore: boolean;
  hasNewer: boolean;
  loadOlder: () => void;
  loadNewer: () => void;
  upsert: (message: Message) => void;
  replaceTemp: (tempGuid: string, message: Message) => void;
  remove: (guid: string) => void;
  /** Latest live window, including while viewing anchored history. */
  newestMessages: Message[];
}

/**
 * Convex read path for an open thread. History comes live from the comma
 * mirror; this session's own sends live in pendingSends until their echo
 * (matched by clientKey or guid) arrives, so the bubble never blinks.
 */
function useConvexMessages(conversationId: ConversationId | null, newest: readonly Message[]): UseMessagesResult {
  const { results, status, loadMore } = usePaginatedQuery(
    commaApi.listMessages,
    conversationId ? { conversationId } : "skip",
    { initialNumItems: 50 },
  );
  const local = usePendingSends(conversationId);
  useEffect(() => {
    if (conversationId && status !== "LoadingFirstPage") afterPaint(() => markOpenRendered(conversationId, true));
  }, [conversationId, status]);
  const remote = useMemo(() => sortThread(results.map(messageToMessage)), [results]);
  const mirrored = useMemo(() => reconcileWindow(remote, [...newest]), [newest, remote]);
  const messages = useMemo(() => hideSelfEchoes(mergeConvexMessages(mirrored, local)), [mirrored, local]);
  // Retire overlays once a real mirrored row owns the send. Otherwise an unsent
  // message could reappear from its old local acknowledgement after retraction.
  useEffect(() => {
    if (!conversationId) return;
    const confirmed = mirrored.filter((message) => !isPendingGuid(message.guid));
    pendingSends.retain(conversationId, (message) => !confirmed.some((row) => row.guid === message.guid ||
      (message.clientKey && row.clientKey === message.clientKey)));
  }, [conversationId, mirrored, local]);
  const upsert = useCallback((message: Message) => {
    if (conversationId) pendingSends.upsert(conversationId, message);
  }, [conversationId]);
  const replaceTemp = useCallback((tempGuid: string, message: Message) => {
    if (conversationId) pendingSends.settle(conversationId, tempGuid, message);
  }, [conversationId]);
  const remove = useCallback((guid: string) => {
    if (conversationId) pendingSends.retain(conversationId, (m) => m.guid !== guid);
  }, [conversationId]);
  const noop = useCallback(() => undefined, []);
  const loadOlder = useCallback(() => {
    if (status === "CanLoadMore") loadMore(50);
  }, [status, loadMore]);
  return {
    messages,
    loading: status === "LoadingFirstPage" && conversationId !== null && messages.length === 0,
    failed: false,
    retry: noop,
    // Older history still exists while its next page loads.
    hasMore: status === "CanLoadMore" || status === "LoadingMore",
    hasNewer: false,
    loadOlder,
    loadNewer: noop,
    upsert,
    replaceTemp,
    remove,
    newestMessages: [...newest],
  };
}

export interface ThreadMessages extends UseMessagesResult {
  /** Shows an intent on a server-held message at once; the returned rollback undoes it if the command fails. */
  pend: (messageGuid: string, edit: PendingEdit) => () => void;
}

const EMPTY_EDITS: PendingEdits = new Map();

export function useMessages(conversationId: ConversationId | null, target: JumpTarget | null): ThreadMessages {
  const conversation = useConversation(conversationId);
  const lastMessageAt = conversation?.lastMessage?.dateCreated ?? null;
  // This window can render the sidebar's newest message while pagination loads,
  // and keeps the active thread's read observer live during a historical jump.
  const newestRows = useQuery(messageWindow, conversationId && lastMessageAt !== null
    ? { conversationId, before: lastMessageAt + 1 } : "skip");
  const newest = useMemo(() => newestRows?.map(messageToMessage) ?? [], [newestRows]);
  const convex = useConvexMessages(!target ? conversationId : null, target ? [] : newest);
  const anchored = useMessageWindow(target ? conversationId : null, target);
  const selected = target ? anchored : convex;
  const [edits, setEdits] = useState<{ conversationId: ConversationId | null; map: PendingEdits }>(() => ({
    conversationId,
    map: EMPTY_EDITS,
  }));
  const baseEdits = edits.conversationId === conversationId ? edits.map : EMPTY_EDITS;
  const activeEdits = useMemo(
    () => retirePendingEdits(baseEdits, selected.messages),
    [baseEdits, selected.messages],
  );
  if (edits.conversationId !== conversationId || activeEdits !== edits.map) {
    setEdits({ conversationId, map: activeEdits });
  }
  const shown = useMemo(() => applyPendingEdits(selected.messages, activeEdits), [selected.messages, activeEdits]);
  const pend = useCallback((messageGuid: string, edit: PendingEdit) => {
    setEdits((current) => {
      const base = current.conversationId === conversationId ? current.map : EMPTY_EDITS;
      return { conversationId, map: new Map(base).set(messageGuid, edit) };
    });
    return () => setEdits((current) => {
      if (current.conversationId !== conversationId || current.map.get(messageGuid) !== edit) return current;
      const next = new Map(current.map);
      next.delete(messageGuid);
      return { conversationId, map: next };
    });
  }, [conversationId]);
  const result = {
    ...selected,
    messages: shown,
    pend,
    newestMessages: newest,
    loading: conversationId !== null && selected.messages.length === 0 && (conversation === undefined || selected.loading),
  };
  return result;
}
