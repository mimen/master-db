import { usePaginatedQuery, useQuery } from "convex/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Question } from "@/device-copy/port";
import type { SideBySidePlatform } from "@/device-copy/side-by-side";
import { mergeConvexMessages, messageToMessage, type ConvexMessage } from "@/lib/convex-adapters";
import { commaApi } from "@/lib/convex-api";
import { shouldUseCopy, useCopyFollow, useCopyStatus, useSideBySideFallenBack } from "@/lib/copy-start";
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

const PAGE_SIZE = 50;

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

interface CopyMessagesValue {
  rows: ConvexMessage[];
  done: boolean;
}

/**
 * Read path for an open thread. Follows `{ ask: "messages", conversationId, count }` from the
 * device copy when complete, while keeping `listMessages` beside it when connected to feed the
 * side-by-side comparator and correct any mismatch. This session's own sends live in pendingSends
 * until their echo arrives, so the bubble never blinks.
 */
function useConvexMessages(
  conversationId: ConversationId | null,
  newest: readonly Message[],
  platform?: SideBySidePlatform,
): UseMessagesResult {
  const [pageState, setPageState] = useState<{ conversationId: ConversationId | null; count: number }>(() => ({
    conversationId,
    count: PAGE_SIZE,
  }));
  const count = pageState.conversationId === conversationId ? pageState.count : PAGE_SIZE;

  const fallenBack = useSideBySideFallenBack();
  const copyStatus = useCopyStatus();
  const copyQuestion = useMemo<Question | null>(
    () => (conversationId && !fallenBack ? { ask: "messages", conversationId, count } : null),
    [conversationId, fallenBack, count],
  );
  const copyAnswer = useCopyFollow(copyQuestion);
  const copyPage = !fallenBack && copyAnswer?.complete ? (copyAnswer.value as CopyMessagesValue) : null;

  const { results, status, loadMore } = usePaginatedQuery(
    commaApi.listMessages,
    conversationId ? { conversationId } : "skip",
    { initialNumItems: PAGE_SIZE },
  );
  const local = usePendingSends(conversationId);

  const usingCopy = useMemo(() => {
    if (!copyPage || !conversationId) return false;
    if (status === "LoadingFirstPage") return true;
    // Wait until Convex has loaded at least the same page size (or exhausted) before comparing.
    if (status !== "Exhausted" && results.length < copyPage.rows.length) return true;
    const liveComparable = !copyPage.done && results.length > copyPage.rows.length
      ? results.slice(0, copyPage.rows.length)
      : results;
    const liveDone = status === "Exhausted" && results.length <= copyPage.rows.length;
    // Convex `.filter(shownInThread).paginate()` can return `CanLoadMore` when remaining raw rows are
    // filtered-out tapbacks/retractions while local-db returns `done: true` with identical visible rows.
    const skipDone = status === "CanLoadMore" && copyPage.done && results.length === copyPage.rows.length;
    return shouldUseCopy({
      key: `messages:${conversationId}:${count}`,
      conversationIds: [conversationId],
      platforms: platform ? [platform] : undefined,
      copyValue: skipDone ? { rows: copyPage.rows } : { rows: copyPage.rows, done: copyPage.done },
      liveValue: skipDone ? { rows: liveComparable } : { rows: liveComparable, done: liveDone },
      ready: copyStatus.caughtUp,
    });
  }, [copyPage, conversationId, copyStatus.caughtUp, status, results, count, platform]);

  // A quick scroll back pages the copy further than the server has answered, and only pages of one size are compared.
  // The server follows, or this conversation would go unchecked for as long as it is open.
  useEffect(() => {
    if (copyPage && status === "CanLoadMore" && results.length < copyPage.rows.length) loadMore(PAGE_SIZE);
  }, [copyPage, status, results.length, loadMore]);

  const readyToRender = copyPage !== null || status !== "LoadingFirstPage";
  useEffect(() => {
    if (conversationId && readyToRender) afterPaint(() => markOpenRendered(conversationId, true));
  }, [conversationId, readyToRender]);

  const activeRows = usingCopy && copyPage ? copyPage.rows : results;
  const remote = useMemo(() => sortThread(activeRows.map(messageToMessage)), [activeRows]);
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
    if (conversationId && usingCopy && copyPage && !copyPage.done) {
      setPageState({ conversationId, count: count + PAGE_SIZE });
    }
    if (status === "CanLoadMore") loadMore(PAGE_SIZE);
  }, [conversationId, usingCopy, copyPage, count, status, loadMore]);
  return {
    messages,
    loading: !usingCopy && status === "LoadingFirstPage" && conversationId !== null && messages.length === 0,
    failed: false,
    retry: noop,
    // Older history still exists while its next page loads.
    hasMore: usingCopy && copyPage ? !copyPage.done : (status === "CanLoadMore" || status === "LoadingMore"),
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
  const platform = conversation?.route.platform;
  // This window can render the sidebar's newest message while pagination loads,
  // and keeps the active thread's read observer live during a historical jump.
  const newestRows = useQuery(messageWindow, conversationId && lastMessageAt !== null
    ? { conversationId, before: lastMessageAt + 1 } : "skip");
  const newest = useMemo(() => newestRows?.map(messageToMessage) ?? [], [newestRows]);
  const convex = useConvexMessages(!target ? conversationId : null, target ? [] : newest, platform);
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
