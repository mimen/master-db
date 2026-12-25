import type { ConnectionState } from "convex/browser";
import { usePaginatedQuery, useQuery } from "convex/react";
import { createElement, useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { Platform } from "react-native";
import { bridgeSnapshot, getSealedChatSnapshot, saveChatSnapshot, subscribeSealedChatSnapshot } from "@/lib/chat-snapshot";
import { agentApi } from "@/lib/agent-api";
import { conversationToChat, type ConvexConversation, withAgents, withDrafts, withTalk } from "@/lib/convex-adapters";
import { applyCopyOverlays, useCopyOverlays } from "@/lib/copy-overlays";
import { shouldUseCopy, useCopyFollow, useOldOnScreen, useShowsCopy } from "@/lib/copy-start";
import { commaApi, talkItemsApi } from "@/lib/convex-api";
import { isCaughtUp } from "@/lib/live-socket";
import type { Question } from "@/device-copy/port";
import { usePendingRenames } from "@/lib/pending-renames";
import { useDirectoryWithPendingSends } from "@/lib/pending-sends";
import { useAgentSettings } from "@/lib/settings";
import { signIn } from "@/lib/sign-in";
import { computeCounts, matchesFilters } from "@shared/chat-state";
import type { ChatSummary, StateCounts, StateFilter, TypeFilter } from "@shared/types";
import { ChatDirectoryContext, useChatDirectory } from "./use-chat-directory";
import { useConnection } from "./use-connection";

interface UseChatsResult {
  chats: ChatSummary[];
  /** The unfiltered universe — search-mode input. */
  allChats: ChatSummary[];
  counts: StateCounts | null;
  loading: boolean;
  /** "behind": connected, but something on screen comes from a copy that is behind. Sending works. */
  error: "offline" | "behind" | null;
  refresh: () => void;
}

/** Fills the tallest list on first paint; a smaller first page grows the list visibly as it loads. */
const CONVERSATION_PAGE = 25;
const CONVERSATIONS_QUESTION: Question = { ask: "conversations" };

/**
 * Every conversation from the device copy when complete, with live Convex paginated queries beside
 * it to feed the side-by-side comparator and correct on any mismatch.
 * Only ChatDirectoryProvider calls this; everything else reads useChatDirectory.
 */
export function useConvexChats(): { chats: ChatSummary[] | null } {
  const copyAnswer = useCopyFollow(CONVERSATIONS_QUESTION);
  const overlays = useCopyOverlays();
  const caughtUp = useConnection(isCaughtUp);
  const browserOnline = useBrowserOnline();

  // A new message re-runs the page holding its conversation, and the busiest conversations sit
  // in the first page. Convex splits a page longer than twice initialNumItems and reads its rows
  // again for the halves, so loadMore asks for no more than that.
  const { results, status, loadMore } = usePaginatedQuery(
    commaApi.listConversations,
    {},
    { initialNumItems: CONVERSATION_PAGE },
  );
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(CONVERSATION_PAGE * 2);
  }, [status, loadMore]);
  // An optimistic update hands back the untouched rows themselves, so they keep their summaries and rows skip rendering.
  const summaries = useRef(new WeakMap<ConvexConversation, ChatSummary>());
  const toSummaries = useCallback((rows: readonly ConvexConversation[]) => rows.map((row) => {
    let chat = summaries.current.get(row);
    if (!chat) summaries.current.set(row, chat = conversationToChat(row));
    return chat;
  }), []);
  const chats = useMemo(() => toSummaries(results), [results, toSummaries]);
  const rawCopyRows = copyAnswer?.complete ? (copyAnswer.value as ConvexConversation[]) : null;
  const copyRows = useMemo(() => applyCopyOverlays(rawCopyRows, overlays), [rawCopyRows, overlays]);
  const copyChats = useMemo(() => (copyRows ? toSummaries(copyRows) : null), [copyRows, toSummaries]);

  const useCopy = copyRows !== null && (status !== "Exhausted" || shouldUseCopy({
    key: "conversations",
    conversationIds: copyRows.map((row) => row._id),
    copyValue: copyRows,
    liveValue: results,
    ready: caughtUp && browserOnline,
  }));
  useShowsCopy(useCopy);

  // Hydrated from sealed storage: bridges the gap until the live list is complete (never plaintext localStorage).
  const snapshot = useSyncExternalStore(subscribeSealedChatSnapshot, getSealedChatSnapshot, () => null);
  useEffect(() => {
    if (status !== "Exhausted") return;
    saveChatSnapshot(chats);
  }, [status, chats]);
  const bridged = useMemo(() => (snapshot && status !== "Exhausted" ? bridgeSnapshot(chats, snapshot) : chats), [snapshot, status, chats]);
  if (useCopy && copyChats) return { chats: copyChats };
  return { chats: status === "LoadingFirstPage" ? snapshot : bridged };
}

const hasTried = (state: ConnectionState) => state.hasEverConnected || state.connectionRetries > 0;

/**
 * Owns the app's one listConversations subscription. Each paginated query carries its own id,
 * so every hook that subscribed separately re-read all ~1,000 conversations, and a thread open
 * that mounted another held the thread's first query behind a second-long list page.
 */
export function ChatDirectoryProvider({ children }: { readonly children: ReactNode }) {
  const { chats: conversations } = useConvexChats();
  // A separate subscription: draft writes as the user types must not re-run listConversations pages.
  const drafts = useQuery(commaApi.listDrafts, {});
  const talk = useQuery(talkItemsApi.listOpen, {});
  const { agentPane } = useAgentSettings();
  const agentChats = useQuery(agentApi.listAgentChats, agentPane ? {} : "skip");
  // Two memos: withDrafts makes new rows, so rerunning it on an agent list update would cost every drafted row its identity.
  const drafted = useMemo(() => conversations && drafts ? withDrafts(conversations, drafts) : conversations, [conversations, drafts]);
  const talked = useMemo(() => drafted && talk ? withTalk(drafted, talk) : drafted, [drafted, talk]);
  const joined = useRef<ChatSummary[]>([]);
  const chats = useMemo(() => {
    if (!talked || !agentChats) return talked;
    joined.current = withAgents(talked, agentChats, joined.current);
    return joined.current;
  }, [talked, agentChats]);
  const shown = usePendingRenames(useDirectoryWithPendingSends(chats));
  return createElement(ChatDirectoryContext.Provider, { value: shown }, children);
}

/**
 * Fetches the complete chat list once and filters locally — filter/lens
 * switches are pure computation, no network.
 */
export function useChats(state: StateFilter, type: TypeFilter, freezeMembership = true, held: string | null = null): UseChatsResult {
  const directory = useChatDirectory();
  const all = useMemo(() => directory ?? [], [directory]);
  const loading = directory === null;
  const refresh = useCallback(() => undefined, []);
  // Convex reconnects on its own; this only surfaces the outage it is already riding out, until
  // the list has caught up. The browser notices a lost network first.
  const old = useOldOnScreen();
  const away = useConnection((state) => (old || hasTried(state)) && !isCaughtUp(state));
  const browserOnline = useBrowserOnline();
  // Without a network the device copy still fills the screen, so a start on a plane says so too, and so does one on
  // Wi-Fi that reaches nothing, once a first try to connect has failed.
  const unreachable = useSyncExternalStore(signIn.subscribe, () => signIn.state() === "unreachable", () => false);
  const offline = !browserOnline || unreachable || away;
  const error = offline ? "offline" : old ? "behind" : null;

  // Passive review lenses (Unread, Settled) freeze membership so an item does
  // not jump while it is being inspected. The active triage queues enumerated
  // below must not: replying and Settle are defined to clear To review /
  // Waiting immediately.
  const frozenRef = useRef<{ state: StateFilter; guids: Set<string> }>({
    state,
    guids: new Set(),
  });
  const chats = useMemo(() => {
    if (state === "all" || state === "unresponded" || state === "waiting" || state === "drafts" || state === "talk" || state === "agents" || state === "snoozed" || !freezeMembership) {
      frozenRef.current = { state, guids: new Set() };
      return all.filter((c) => c.conversationId === held || matchesFilters(c, state, type));
    }
    if (frozenRef.current.state !== state) frozenRef.current = { state, guids: new Set() };
    const frozen = frozenRef.current.guids;
    return all.filter((c) => {
      if (matchesFilters(c, state, type)) {
        frozen.add(c.conversationId);
        return true;
      }
      return frozen.has(c.conversationId) && matchesFilters(c, "all", type);
    });
  }, [all, state, type, freezeMembership, held]);
  // Unknown, not zero, until the first list arrives: a zero would paint and then jump.
  const counts = useMemo(() => (directory === null ? null : computeCounts(all, type)), [directory, all, type]);

  return { chats, allChats: all, counts, loading, error, refresh };
}

function subscribeOnline(onChange: () => void): () => void {
  if (Platform.OS !== "web" || typeof window === "undefined") return () => undefined;
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

function useBrowserOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => Platform.OS !== "web" || typeof navigator === "undefined" || navigator.onLine,
    () => true,
  );
}
