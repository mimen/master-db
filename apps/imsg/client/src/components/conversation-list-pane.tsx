import type { ChatSummary, ConversationId, StateCounts } from "@shared/types";
import { useConvexAuth, useQuery } from "convex/react";
import { router } from "expo-router";
import { memo, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FlatList, Platform, Pressable, StyleSheet, Text, type TextInput, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { FlashList } from "@shopify/flash-list";


import { disambiguators, type HandleTiebreak } from "@shared/address";
import { TODAY_SETTLE_GROUP } from "@shared/today";
import { ChatRow } from "./chat-row";
import { FilterChipRow, ViewNav } from "./conversation-filters";
import { ConversationFiltersPanel, EmptyLens, TalkPersonRow } from "./lazy-surfaces";
import { Collapse } from "./motion/collapse";
import { SkeletonList } from "./skeleton-list";

import Menu08Icon from "@hugeicons/core-free-icons/Menu08Icon";
import PencilEdit02Icon from "@hugeicons/core-free-icons/PencilEdit02Icon";
import { ChromeIconButton } from "./sidebar/chrome-icon-button";
import { SidebarChrome } from "./sidebar/sidebar-chrome";
import { SidebarFooter } from "./sidebar/sidebar-footer";
import { SidebarFrame } from "./sidebar/sidebar-frame";
import { SidebarHeader } from "./sidebar/sidebar-header";
import { SidebarSearchField } from "./sidebar/sidebar-search-field";
import { SyntheticScrollThumb } from "./sidebar/synthetic-scroll-thumb";
import { useConversationListKeyboard } from "./conversations/use-conversation-list-keyboard";
import { type ConversationListHandle, useConversationListViewport } from "./conversations/use-conversation-list-viewport";
import { useConversationSearch } from "./conversations/use-conversation-search";
import { PHONE_TAB_BAR_CLEARANCE } from "./phone-tab-bar";
import { TriageGeometry } from "@/constants/triage-theme";
import { headerFace } from "@/lib/header-font";

import { publishRenderedOrder } from "@/hooks/use-queue-position";
import { onTriageResolved, onTriageUndo, settleAllChats } from "@/hooks/use-triage-actions";
import { useTheme } from "@/hooks/use-theme";
import { useToday } from "@/hooks/use-today";
import { useAppBadge } from "@/lib/app-badge";
import { useType } from "@/hooks/use-type";
import { useMinuteClock } from "@/lib/clock";
import { accountsApi, commaApi } from "@/lib/convex-api";
import { usePendingScheduled } from "@/lib/pending-scheduled";
import {
  activeChips,
  checkboxCounts,
  DEFAULT_INBOX_FILTERS,
  DEFAULT_REFINEMENTS,
  deriveInboxModel,
  desktopInboxTitle,
  filterInbox,
  includeTalkPeople,
  narrowToday,
  platformsInUse,
  tagsInUse,
  planChats,
  viewCounts,
  viewName,
  viewOf,
  VIEWS,
  type InboxFilters,
  type InboxRow,
  type OpenTalkPerson,
  type Refinements,
} from "@/lib/inbox-model";
import {
  deleteView,
  hydrateInboxFilters,
  inboxFilterSnapshot,
  lensFilters,
  saveView,
  setLensFilters,
  subscribeInboxFilters,
  type SavedView,
} from "@/lib/palette/saved-views";
import { SIDEBAR_TITLE_HEIGHT } from "@/lib/sidebar-metrics";
import { advanceOrder, planToday, settleAllTargets, todayHeader, type TodaySectionKey } from "@/lib/today";
import { InfoTip, TodayHeaderCard } from "./today-header";
import { isListMode, registerFocusTarget, requestFocus, subscribeListMode } from "@/lib/keyboard/controller";
import { keyboardDriven, subscribeKeyboardDriven } from "@/components/ui/interaction";
import { shortcutFor } from "@/lib/keyboard/registry";
import { nextLeaving, withLeaving, withoutLeaving, type LeavingRow } from "@/lib/leaving-rows";

// FlashList 2 RecyclerView commitLayout increments internal state until
// measured item sizes settle. On RN-web they don't (fractional flex + chrome
// header) — that's React #185 in commitLayout, stack pointing at FlashList
// inside ConversationListPane. Contacts already uses FlatList for this reason.
const ConversationScrollList = Platform.OS === "web" ? FlatList : FlashList;
const PENDING_SCHEDULED = new Set(["pending", "in-progress"]);
const EMPTY_TOGGLE_COUNTS = { attachments: 0, links: 0, pinned: 0, favorites: 0, settled: 0, scheduled: 0 };
const EMPTY_LIST: never[] = [];
const rowKey = (row: InboxRow): string => row.key;

interface ConversationListPaneProps {
  chats: ChatSummary[];
  /** Unfiltered universe — what search mode searches. */
  allChats: ChatSummary[];
  counts: StateCounts | null;
  filters: InboxFilters;
  loading: boolean;
  /** The last chat-list fetch failed; the list is the saved copy. */
  offline: boolean;
  wide: boolean;
  /** The Messages workspace is in front, so its lens chords are live. */
  active?: boolean;
  selectedId?: ConversationId;
  /** Open talk items for people without a Comma conversation yet. */
  talkPeople?: readonly OpenTalkPerson[];
  selectedTalkPersonId?: string | null;
  /** The open conversation the workspace keeps in its slot after it is handled (desktop). */
  held?: ConversationId | null;
  onFiltersChange: (filters: InboxFilters) => void;
  onOpenChat: (chat: ChatSummary) => void;
  onOpenTalkPerson?: (person: OpenTalkPerson) => void;
  /** Glide-mode j/k selection: show the thread without focusing or marking
   * read. Required — keyboard moves must never fall back to opening. */
  onPreviewChat: (chat: ChatSummary) => void;
  onRefresh: () => void;
  onNewMessage: () => void;
}

export function ConversationListPane({
  chats,
  allChats,
  counts,
  filters,
  loading,
  offline,
  wide,
  active = true,
  selectedId,
  talkPeople,
  selectedTalkPersonId = null,
  held = null,
  onFiltersChange,
  onOpenChat,
  onOpenTalkPerson,
  onPreviewChat,
  onRefresh,
  onNewMessage,
}: ConversationListPaneProps) {
  const theme = useTheme();
  const type = useType();
  const iosMobile = Platform.OS === "ios" && !wide;
  const search = useConversationSearch({ filters, onFiltersChange });
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterMounted, setFilterMounted] = useState(false);
  const [filterAnchor, setFilterAnchor] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const store = useSyncExternalStore(subscribeInboxFilters, inboxFilterSnapshot, inboxFilterSnapshot);

  // Refinements belong to the lens; People is the workspace's type lens, remembered per lens too.
  const refinements: Refinements = store.byLens[filters.state]?.refinements ?? DEFAULT_REFINEMENTS;
  const setRefinements = useCallback((next: Refinements) => {
    setLensFilters(filters.state, { type: filters.type, refinements: next });
  }, [filters.state, filters.type]);
  const setType = useCallback((type: InboxFilters["type"]) => {
    setLensFilters(filters.state, { type, refinements });
    onFiltersChange({ ...filters, type });
  }, [filters, refinements, onFiltersChange]);
  const selectLens = useCallback((lens: InboxFilters["state"]) => {
    const remembered = lensFilters(lens, DEFAULT_INBOX_FILTERS.type);
    search.applyFilters({ state: lens, type: remembered.type });
  }, [search]);
  // Once the remembered filters load, the lens on screen takes its own People filter without wiping an active search.
  const syncHydratedLens = useEffectEvent(() => {
    const remembered = lensFilters(filters.state, DEFAULT_INBOX_FILTERS.type);
    if (remembered.type !== filters.type) onFiltersChange({ ...filters, type: remembered.type });
  });
  useEffect(() => { void hydrateInboxFilters().then(() => syncHydratedLens()); }, []);
  const openView = useCallback((view: SavedView) => {
    setLensFilters(view.state, { type: view.type, refinements: view.refinements });
    search.applyFilters({ state: view.state, type: view.type });
  }, [search]);
  // ⌘1..⌘9 open the views in VIEWS order, while Messages is in front. Editable-safe: a chord never types.
  const selectLensFromKey = useEffectEvent(selectLens);
  useEffect(() => {
    if (Platform.OS !== "web" || !wide || !active) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const view = VIEWS[Number(event.key) - 1];
      if (!view) return;
      event.preventDefault();
      selectLensFromKey(view.id);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [wide, active]);
  // The "Has a scheduled message" refinement drops a cancelled or sent row on the tap, like the footer count.
  const scheduledRows = usePendingScheduled(useQuery(commaApi.listScheduled, {}));
  const scheduled = useMemo(() => new Set((scheduledRows ?? [])
    .filter((row) => PENDING_SCHEDULED.has(row.status))
    .flatMap((row) => (row.conversationId ? [row.conversationId] : []))), [scheduledRows]);
  useEffect(() => {
    const stopResolved = onTriageResolved(onRefresh);
    const stopUndo = onTriageUndo(onRefresh);
    return () => {
      stopResolved();
      stopUndo();
    };
  }, [onRefresh]);
  // Wide chrome sits in the flow above the list; the phone bar floats over it.
  const topBarH = wide ? 0 : SIDEBAR_TITLE_HEIGHT;
  const filterBtnRef = useRef<View>(null);
  const selectedPositionRef = useRef<{ conversationId: ConversationId; index: number } | null>(null);

  // Desktop opens filters as a popover mounted at the button; mobile as a sheet.
  // useCallback, not a bare arrow: the compiler can't prove a render-scope
  // function that touches a ref is never called during render, and bails.
  const openFilters = useCallback((): void => {
    setFilterMounted(true);
    if (wide && filterBtnRef.current) {
      filterBtnRef.current.measureInWindow((x, y, width, height) => {
        setFilterAnchor({ x, y, width, height });
        setFilterOpen(true);
      });
    } else {
      setFilterAnchor(null);
      setFilterOpen(true);
    }
  }, [wide]);
  // Search is a MODE, not a compound filter: typing searches the FULL
  // universe, superseding the badge filters; clearing the query
  // restores the badge view untouched (docs: Gmail/Superhuman convention).
  // Policy (lens wipe, deep-search tagging, clear paths) lives in
  // useConversationSearch; this pane only renders and scrolls.
  // Universe = allChats (search spans everything); blank-query browsing uses
  // useChats' FROZEN membership so triage rows never vanish mid-pass. (The
  // remount theory that motivated a single array was disproved by the
  // Playwright trap — the blur was keyboardDismissMode.)
  const browseIds = useMemo(() => new Set(chats.map((c) => c.conversationId)), [chats]);
  // Minute resolution: ages and the Today / This week boundary move with it.
  const now = useMinuteClock();
  const refine = useMemo(() => ({ refinements, scheduled, now }), [refinements, scheduled, now]);
  // Today's plan runs on every lens: it is also the Today tab's count.
  const today = useToday();
  // The section the held row sat in when the hold began, so a reply cannot drop it out of New since or Below the line.
  const [heldAt, setHeldAt] = useState<{ conversationId: ConversationId; section: TodaySectionKey | undefined } | null>(null);
  const heldSection = heldAt?.conversationId === held ? heldAt.section : undefined;
  const todayChats = useMemo(() => (today.mail.length ? [...allChats, ...today.mail] : allChats), [allChats, today.mail]);
  const plan = useMemo(() => planToday(today.view, todayChats, { held, heldSection, now }), [today.view, todayChats, held, heldSection, now]);
  // What Today lists and Settle all reaches, under the filters. The tab, the badge and the header count the whole plan.
  const shownPlan = useMemo(() => narrowToday(plan, filters.type, refine), [plan, filters.type, refine]);
  if ((heldAt?.conversationId ?? null) !== held) {
    setHeldAt(held === null ? null : { conversationId: held, section: plan.sections.find((section) => section.rows.some((row) => row.chat.conversationId === held))?.key });
  }
  const [openFolds, setOpenFolds] = useState<ReadonlySet<TodaySectionKey>>(() => new Set());
  const toggleFold = useCallback((key: TodaySectionKey) => setOpenFolds((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  }), []);
  const settleSection = useCallback((key: TodaySectionKey) => {
    const section = shownPlan.sections.find((candidate) => candidate.key === key);
    if (section) void settleAllChats(settleAllTargets(today.view, section.rows.map((row) => row.chat)));
  }, [shownPlan, today.view]);
  const onToday = filters.state === "today";
  const talkPeopleCount = talkPeople?.length ?? 0;
  // Each view counts what it would show: its own remembered People filter, the one opening it restores.
  const lensCounts = useMemo(() => counts && viewCounts(allChats, counts, plan.toGo,
    (lens) => lens === filters.state ? filters.type : store.byLens[lens]?.type ?? DEFAULT_INBOX_FILTERS.type,
    talkPeopleCount),
  [counts, plan.toGo, allChats, filters.state, filters.type, store.byLens, talkPeopleCount]);
  useAppBadge(today.view === undefined ? undefined : plan.toGo);
  // Explicitly memoised: full passes over every conversation, plus a per-chat
  // participant scan while searching.
  const deskModel = useMemo(
    () => deriveInboxModel(allChats, filters, search.query, search.deepMatches, browseIds, refine, onToday ? { plan: shownPlan, openFolds } : undefined, talkPeople),
    [allChats, filters, search.query, search.deepMatches, browseIds, refine, onToday, shownPlan, openFolds, talkPeople],
  );
  // Today's rows count folded sections too; the other lenses count what their filter lets through.
  const todayRows = useMemo(() => planChats(plan), [plan]);
  const talkPeopleTotal = filters.state === "talk" && includeTalkPeople(filters.type) ? talkPeopleCount : 0;
  const talkPeopleShowing = filters.state === "talk" && includeTalkPeople(filters.type, refine) ? talkPeopleCount : 0;
  // The lens as Also include widens it, before the narrowing controls, so what shows never outnumbers it.
  const lensTotal = useMemo(() => onToday ? todayRows.length
    : filterInbox(allChats, filters, "", undefined, browseIds, { ...refine, refinements: { ...DEFAULT_REFINEMENTS, include: refine.refinements.include } }).length + talkPeopleTotal,
  [onToday, todayRows, allChats, filters, browseIds, refine, talkPeopleTotal]);
  const lensShowing = onToday ? planChats(shownPlan).length : deskModel.listChats.length + talkPeopleShowing;
  // Only passed to ConversationFiltersPanel; skipping until the popover opens avoids 8 O(N) scans on cold boot.
  const toggleCounts = useMemo(
    () => !filterMounted ? EMPTY_TOGGLE_COUNTS
      : onToday ? checkboxCounts(todayRows, { ...filters, state: "all" }, undefined, refine)
      : checkboxCounts(allChats, filters, browseIds, refine),
    [filterMounted, onToday, todayRows, allChats, filters, browseIds, refine],
  );
  const tags = useMemo(() => (filterMounted ? tagsInUse(allChats) : EMPTY_LIST), [filterMounted, allChats]);
  // Today lists mail beside the messages, so its Service menu offers Gmail.
  const platforms = useMemo(
    () => (filterMounted ? platformsInUse(onToday ? todayChats : allChats) : EMPTY_LIST),
    [filterMounted, onToday, todayChats, allChats],
  );
  const { isAuthenticated } = useConvexAuth();
  const accounts = useQuery(accountsApi.listAccounts, isAuthenticated ? {} : "skip");
  const personalMail = useMemo(() => new Set((accounts ?? []).flatMap((account) => account.gmailApp === "personal" ? [account._id as string] : [])), [accounts]);
  // Today ignores Sort and Also include, so their chips would claim a filter that isn't there.
  const chips = activeChips(filters, refinements).filter((chip) => !onToday || !(chip.key === "order" || chip.key.startsWith("include-")));
  const lensLabel = viewOf(filters.state).label;
  const clearAll = useCallback(() => {
    setLensFilters(filters.state, { type: DEFAULT_INBOX_FILTERS.type, refinements: DEFAULT_REFINEMENTS });
    onFiltersChange({ ...filters, type: DEFAULT_INBOX_FILTERS.type });
  }, [filters, onFiltersChange]);
  const removeChip = useCallback((chip: (typeof chips)[number]) => {
    const next = chip.remove(filters, refinements);
    setLensFilters(filters.state, { type: next.filters.type, refinements: next.refinements });
    if (next.filters.type !== filters.type) onFiltersChange(next.filters);
  }, [filters, refinements, onFiltersChange]);
  const glide = useSyncExternalStore(subscribeListMode, isListMode, () => false);
  // Glide follows the keyboard; a pointer click inside it must not leave the ring behind.
  const keyboardNav = useSyncExternalStore(subscribeKeyboardDriven, keyboardDriven, () => false);

  // A row that leaves the view (settle, swipe, a reply landing) stays in its slot and collapses
  // on smooth while the rows below close the gap. Switching lens or query cuts as before.
  // Tracked during render, not in an effect, so the row is never missing for a frame.
  // Section rows ride the same path, so an emptied age group folds away with its last row.
  const modelRows = deskModel.rows;
  const [seen, setSeen] = useState<{
    viewKey: string;
    rows: readonly InboxRow[];
    leaving: ReadonlyMap<string, LeavingRow<InboxRow>>;
  }>({ viewKey: search.viewKey, rows: modelRows, leaving: new Map() });
  if (seen.viewKey !== search.viewKey || seen.rows !== modelRows) {
    setSeen({
      viewKey: search.viewKey,
      rows: modelRows,
      leaving: seen.viewKey === search.viewKey ? nextLeaving(seen.rows, modelRows, seen.leaving, rowKey) : new Map(),
    });
  }
  const leaving = seen.leaving;
  const rows = useMemo(() => withLeaving(modelRows, leaving, rowKey), [modelRows, leaving]);
  // j/k scroll by rendered index, and a row still folding away sits in the list ahead of the ones after it.
  const keyboardModel = useMemo(() => {
    if (leaving.size === 0) return deskModel;
    const at = new Map(rows.map((row, index) => [rowKey(row), index]));
    return { ...deskModel, navigationEntries: deskModel.navigationEntries.map((entry) => ({ ...entry, index: at.get(rowKey(deskModel.rows[entry.index]!)) ?? entry.index })) };
  }, [deskModel, rows, leaving]);
  // The thread's "2 of 41" and auto-advance read the order this list renders.
  // Today advances through its folded groups too, so the end of one group leads into the next.
  const advancing = useMemo(() => onToday && !search.query.trim() ? advanceOrder(shownPlan, openFolds) : deskModel.listChats,
    [onToday, search.query, shownPlan, openFolds, deskModel.listChats]);
  useEffect(() => publishRenderedOrder(advancing), [advancing]);
  useEffect(() => () => publishRenderedOrder(null), []);
  const dropLeaving = useCallback((key: string): void => {
    setSeen((current) => (current.leaving.has(key) ? { ...current, leaving: withoutLeaving(current.leaving, key) } : current));
  }, []);

  // All imperative list scrolling (glide pinning, view resets, reorder
  // recovery) and the synthetic thumb live in the viewport hook.
  const listRef = useRef<ConversationListHandle>(null);
  const viewport = useConversationListViewport({
    renderedChats: deskModel.listChats,
    chromeHeight: topBarH,
    viewKey: search.viewKey,
    listRef,
  });
  useEffect(() => {
    if (!wide || !selectedId) { selectedPositionRef.current = null; return; }
    const selectedIndex = deskModel.listChats.findIndex((chat) => chat.conversationId === selectedId);
    const prior = selectedPositionRef.current;
    selectedPositionRef.current = { conversationId: selectedId, index: selectedIndex };
    if (prior?.conversationId !== selectedId || prior.index <= 0 || selectedIndex !== 0) return;
    requestAnimationFrame(() => listRef.current?.scrollToOffset({ offset: 0, animated: false }));
  }, [deskModel.listChats, selectedId, wide]);

  // FlashList's cell memo compares renderItem by identity, so a fresh arrow here
  // re-renders every mounted row on every render of this pane.
  // One person's second number or email reads as a duplicate row without its handle.
  const handles = useMemo(() => disambiguators(allChats), [allChats]);
  const renderRow = useCallback(
    ({ item: row }: { item: InboxRow }) => (
      <InboxCell
        row={row}
        gone={leaving.has(row.key)}
        onCollapsed={dropLeaving}
        labelColor={theme.textTertiary}
        handle={row.kind === "chat" ? handles.get(row.chat.conversationId) : undefined}
        personal={row.kind === "chat" && row.chat.route.accountId !== null && personalMail.has(row.chat.route.accountId)}
        selected={wide && (row.kind === "chat" ? selectedId === row.chat.conversationId : row.kind === "talk-person" ? selectedTalkPersonId === row.person.personId : false)}
        keyboardFocused={row.kind === "chat" && wide && glide && keyboardNav && selectedId === row.chat.conversationId}
        onOpen={onOpenChat}
        onOpenTalkPerson={onOpenTalkPerson}
        agentLens={filters.state === "agents"}
        talkLens={filters.state === "talk"}
        boldUnread={filters.state === "unresponded" || filters.state === "unread"}
        onToggleFold={toggleFold}
        onSettleAll={row.kind === "section" && row.key === SETTLE_SECTION_ROW_KEY ? settleSection : undefined}
      />
    ),
    [theme.textTertiary, leaving, dropLeaving, handles, personalMail, wide, glide, keyboardNav, selectedId, selectedTalkPersonId, onOpenChat, onOpenTalkPerson, filters.state, toggleFold, settleSection],
  );
  // To review and Unread show what happened and the next step once they empty; other views say
  // their own line, and a search or a filter the plain one.
  const narrowed = search.query !== "" || chips.length > 0;
  const emptyLens = !narrowed && (filters.state === "unresponded" || filters.state === "unread") ? filters.state : null;

  useConversationListKeyboard({
    enabled: wide,
    model: keyboardModel,
    selectedId,
    viewport,
    search,
    onOpenChat,
    onPreviewChat,
  });

  const unregisterSearch = useRef<(() => void) | null>(null);
  const searchInputRef = useCallback((node: TextInput | null): undefined => {
    unregisterSearch.current?.();
    unregisterSearch.current = node ? registerFocusTarget("list-search", () => node) : null;
  }, []);

  const searchField = (
    <SidebarSearchField
      value={search.query}
      accessibilityLabel="Search conversations and messages"
      inputRef={searchInputRef}
      onUnmount={search.cancelDeepSearch}
      onChangeText={search.setQuery}
      onClear={() => search.clear()}
      shortcut={shortcutFor("list.focusSearch")}
    />
  );

  const filterButton = (
    <View>
      <ChromeIconButton
        ref={filterBtnRef}
        hugeIcon={Menu08Icon}
        accessibilityLabel={chips.length > 0 ? `Filter conversations, ${chips.length} active` : "Filter conversations"}
        onPress={openFilters}
      />
      {chips.length > 0 ? (
        <View pointerEvents="none" style={[styles.badge, { backgroundColor: theme.text, borderColor: theme.popBg }]}>
          <Text style={[styles.badgeText, { color: theme.popBg }]}>{chips.length}</Text>
        </View>
      ) : null}
    </View>
  );
  const viewNav = <ViewNav state={filters.state} counts={lensCounts} onSelect={selectLens} phone={!wide} />;
  const newButton = <ChromeIconButton hugeIcon={PencilEdit02Icon} accessibilityLabel="New message" onPress={onNewMessage} />;
  const chrome = wide ? (
    <SidebarHeader
      testID="triage-queue-header"
      search={searchField}
      actions={
        <>
          {filterButton}
          {newButton}
        </>
      }
      below={
        <>
          {/* The navigation shows the view; this names it for screen readers and the page outline. */}
          <Text accessibilityRole="header" style={styles.visuallyHidden}>{desktopInboxTitle(filters)}</Text>
          {viewNav}
        </>
      }
    />
  ) : (
    <SidebarChrome actions={<>{filterButton}{newButton}</>} />
  );

  const pane = (
    <SidebarFrame
      chrome={chrome}
      footer={wide ? <SidebarFooter workspace="messages" /> : null}
      thumb={<SyntheticScrollThumb state={viewport.thumb} />}
    >
      {/* Filters ride the list header, passing behind the glass top bar.
          Wide search is sticky chrome. */}
      <ConversationScrollList
          testID="conversation-list-scroll"
          // FlashListRef and FlatList's ref don't overlap; callers only use
          // scrollToOffset / scrollToIndex (ConversationListHandle).
          ref={listRef as never}
          // Until the first listConversations page lands, Today's plan would claim the queue is cleared.
          data={loading ? [] : rows}
          keyExtractor={rowKey}
          {...(Platform.OS === "web" ? {} : { getItemType: (row: InboxRow) => row.kind })}
          // Native-only: FlatList has no drawDistance, and FlashList's is what
          // keeps a fast iOS flick from showing blanks (default is 250px).
          {...(Platform.OS === "web" ? {} : { drawDistance: 1500 })}
          keyboardShouldPersistTaps="handled"
          // Native-only: RNW's on-drag treats ANY scroll event as a drag and
          // BLURS the focused input — our scroll-to-top on keystroke was
          // killing search focus (the caught-in-the-act bug).
          keyboardDismissMode={Platform.OS === "web" ? "none" : "on-drag"}
          viewabilityConfig={viewport.viewabilityConfig}
          onViewableItemsChanged={viewport.onViewableItemsChanged}
          contentContainerStyle={{
            paddingTop: Platform.OS === "web" ? 0 : topBarH,
            // The phone's floating tab bar covers the last rows otherwise.
            paddingBottom: wide ? 12 : PHONE_TAB_BAR_CLEARANCE,
            paddingHorizontal: TriageGeometry.listGutter,
          }}
          automaticallyAdjustContentInsets={iosMobile ? false : undefined}
          automaticallyAdjustsScrollIndicatorInsets={iosMobile ? false : undefined}
          contentInsetAdjustmentBehavior={iosMobile ? "never" : undefined}
          showsVerticalScrollIndicator={false}
          onLayout={(e) => viewport.onLayout(e.nativeEvent.layout.height)}
          onScroll={viewport.onScroll}
          scrollEventThrottle={16}
          ListHeaderComponent={
            <View
              style={{
                // FlashList on web drops contentContainerStyle paddingTop; the
                // header has to own the chrome offset or search sits under the bar.
                paddingTop: Platform.OS === "web" ? topBarH : 0,
              }}
            >
              {/* Mounted empty so a screen reader announces the text when it arrives. */}
              <View role="status" aria-live="polite">
                {offline && (
                  <View testID="offline-bar" style={[styles.offlineBar, { backgroundColor: theme.backgroundElement }]}>
                    <Ionicons aria-hidden name="cloud-offline-outline" size={13} color={theme.textSecondary} />
                    <Text style={[styles.offlineText, { color: theme.textSecondary }]}>{allChats.length > 0 ? "Offline. Messages send when you reconnect." : "Offline. Reconnecting…"}</Text>
                  </View>
                )}
              </View>
              {!wide && (
                <View testID="phone-list-header">
                  <View style={styles.phoneLenses}>{viewNav}</View>
                  <View style={styles.phoneSearch}>{searchField}</View>
                </View>
              )}
                            {search.active && search.mailMatches > 0 ? (
                <Pressable
                  accessibilityRole="link"
                  onPress={() => router.push({ pathname: "/search", params: { query: search.normalizedQuery } })}
                  style={({ hovered }: { hovered?: boolean }) => [styles.mailMatches, hovered && { backgroundColor: theme.rowHover }]}
                >
                  <Text style={[styles.lensNote, { color: theme.textSecondary, fontSize: type.secondary }]}>
                    {search.mailMatches} {search.mailMatches === 1 ? "match" : "matches"} in Mail →
                  </Text>
                </Pressable>
              ) : null}
              {onToday && !search.active ? (
                <TodayHeaderCard header={loading ? { kind: "loading" } : todayHeader(today.view, plan)} dayStart={today.view?.dayStart ?? today.dayStart} onRequest={(mode) => void today.request(mode)} />
              ) : null}
              {!search.active && (!onToday || chips.length > 0) ? (
                <FilterChipRow
                  chips={chips}
                  views={onToday ? [] : store.views}
                  phone={!wide}
                  countLine={`${lensShowing} of ${lensTotal} match`}
                  onRemove={removeChip}
                  onClearAll={clearAll}
                  onOpenView={openView}
                  onDeleteView={(view) => deleteView(view.id)}
                />
              ) : null}
            </View>
          }
          ListEmptyComponent={
            loading ? (
              <SkeletonList />
            ) : emptyLens ? (
              <EmptyLens
                lens={emptyLens}
                chats={allChats}
                counts={{ unresponded: counts?.unresponded ?? 0 }}
                now={Date.now()}
                onOpenChat={(chat) => {
                  onOpenChat(chat);
                  requestFocus("composer");
                }}
                onSeeAllWaiting={() => selectLens("waiting")}
                onGoToNeedsReply={() => selectLens("unresponded")}
              />
            ) : (
              <View style={styles.empty}>
                <Text style={[styles.emptyText, { color: theme.textSecondary }]}>{narrowed ? "No conversations" : viewOf(filters.state).empty}</Text>
              </View>
            )
          }
          renderItem={renderRow}
        />
      {filterMounted && (
        <ConversationFiltersPanel
          visible={filterOpen}
          onClose={() => setFilterOpen(false)}
          anchor={filterAnchor}
          type={filters.type}
          refinements={refinements}
          onTypeChange={setType}
          onRefinementsChange={setRefinements}
          onClearAll={clearAll}
          onSaveView={() => saveView({ name: viewName(filters, refinements), state: filters.state, type: filters.type, refinements })}
          tags={tags}
          platforms={platforms}
          counts={toggleCounts}
          showing={lensShowing}
          total={lensTotal}
          lensLabel={lensLabel}
          today={onToday}
        />
      )}
    </SidebarFrame>
  );
  return pane;
}

/**
 * One list cell. Memoized with primitive props so a click or a lens switch re-renders only the
 * cells whose row, selection or leave state changed, not all ~700 mounted ones.
 */
const InboxCell = memo(function InboxCell({ row, gone, onCollapsed, labelColor, handle, personal, selected, keyboardFocused, onOpen, onOpenTalkPerson, agentLens, talkLens, boldUnread, onToggleFold, onSettleAll }: {
  readonly row: InboxRow;
  readonly gone: boolean;
  readonly onCollapsed: (key: string) => void;
  readonly labelColor: string;
  readonly handle: HandleTiebreak | undefined;
  readonly personal: boolean;
  readonly selected: boolean;
  readonly keyboardFocused: boolean;
  readonly onOpen: (chat: ChatSummary) => void;
  readonly onOpenTalkPerson?: (person: OpenTalkPerson) => void;
  readonly agentLens: boolean;
  readonly talkLens: boolean;
  readonly boldUnread: boolean;
  readonly onToggleFold: (key: TodaySectionKey) => void;
  readonly onSettleAll?: (key: TodaySectionKey) => void;
}) {
  return (
    // A leaving row ignores input, so a click mid-fold never reopens what was just settled.
    <View pointerEvents={gone ? "none" : "auto"}>
      <Collapse collapsed={gone} onCollapsed={() => onCollapsed(row.key)} rowKey={row.key}>
        {row.kind === "section" ? (
          row.fold || row.detail !== undefined ? <TodaySectionHeader row={row} onToggleFold={onToggleFold} onSettleAll={onSettleAll} /> : (
            <View style={styles.group}>
              <Text accessibilityRole="header" style={[styles.groupLabel, { color: labelColor }]}>{row.label}</Text>
              <Text style={[styles.groupCount, { color: labelColor }]}>{row.count}</Text>
            </View>
          )
        ) : row.kind === "talk-person" ? (
          <TalkPersonRow person={row.person} selected={selected} onOpen={onOpenTalkPerson} />
        ) : (
          <ChatRow chat={row.chat} handle={handle} personal={personal} selected={selected} keyboardFocused={keyboardFocused} onOpen={onOpen} agentLens={agentLens} talkLens={talkLens} boldUnread={boldUnread} today={row.today} leaving={gone} />
        )}
      </Collapse>
    </View>
  );
});

const SETTLE_SECTION: TodaySectionKey = `group:${TODAY_SETTLE_GROUP}`;
const SETTLE_SECTION_ROW_KEY = `section-today-${SETTLE_SECTION}`;

/** A Today section: a group title with its context line, or a fold (Below the line, Settled today). The settle group gets Settle all. */
function TodaySectionHeader({ row, onToggleFold, onSettleAll }: {
  readonly row: Extract<InboxRow, { kind: "section" }>;
  readonly onToggleFold: (key: TodaySectionKey) => void;
  readonly onSettleAll?: (key: TodaySectionKey) => void;
}) {
  const theme = useTheme();
  const fold = row.fold;
  const [explained, setExplained] = useState(false);
  const info = row.detail ? <InfoTip text={row.detail} onPress={() => setExplained((open) => !open)} /> : null;
  const detail = row.detail && explained ? <Text style={[styles.todayDetail, { color: theme.textTertiary }]}>{row.detail}</Text> : null;
  if (fold) {
    return (
      <Pressable
        testID="today-fold"
        accessibilityRole="button"
        accessibilityLabel={[row.label, row.preview, row.count].filter(Boolean).join(", ")}
        aria-expanded={fold.open}
        onPress={() => onToggleFold(fold.key)}
        style={({ hovered }) => [styles.fold, hovered && { backgroundColor: theme.rowHover }]}
      >
        <View style={styles.foldText}>
          <View style={styles.todayTitleRow}>
            {row.tone === "fresh" ? <View style={[styles.freshDot, { backgroundColor: theme.accent }]} /> : null}
            <Text accessibilityRole="header" numberOfLines={1} style={[styles.foldLabel, { color: theme.textSecondary }]}>{row.label}</Text>
            {row.preview ? <Text testID="today-fold-preview" numberOfLines={1} style={[styles.foldPreview, { color: theme.textTertiary }]}>{row.preview}</Text> : null}
            {info}
          </View>
          {detail}
        </View>
        <View style={styles.chev}>
          <Text style={[styles.groupCount, { color: theme.textTertiary }]}>{row.count}</Text>
          <Ionicons aria-hidden name={fold.open ? "chevron-down" : "chevron-forward"} size={11} color={theme.textTertiary} />
        </View>
      </Pressable>
    );
  }
  return (
    <View testID="today-group" style={styles.todayGroup}>
      <View style={styles.todayTop}>
        <View style={styles.todayTitleRow}>
          {row.tone === "fresh" ? <View style={[styles.freshDot, { backgroundColor: theme.accent }]} /> : null}
          <Text accessibilityRole="header" style={[styles.todayTitle, { color: theme.text }]}>{row.label}</Text>
          {info}
        </View>
        <View style={styles.todayActions}>
          {onSettleAll && row.key === SETTLE_SECTION_ROW_KEY ? (
            <Pressable
              testID="today-settle-all"
              accessibilityRole="button"
              accessibilityLabel={`Settle all ${row.count} in ${row.label}`}
              onPress={() => onSettleAll(SETTLE_SECTION)}
              style={({ hovered, pressed }) => [styles.settleAll, { borderColor: theme.chipBorder, backgroundColor: hovered || pressed ? theme.rowHover : theme.chipBg }]}
            >
              <Text style={[styles.settleAllText, { color: theme.text }]}>Settle all</Text>
            </Pressable>
          ) : null}
          <Text style={[styles.groupCount, { color: theme.textTertiary }]}>{row.count}</Text>
        </View>
      </View>
      {detail}
    </View>
  );
}

const styles = StyleSheet.create({
  mailMatches: { borderRadius: 8, paddingBottom: 6 },
  todayGroup: { paddingBottom: 5, paddingHorizontal: 10, paddingTop: 14 },
  todayTop: { alignItems: "baseline", flexDirection: "row", gap: 8, justifyContent: "space-between" },
  todayTitleRow: { alignItems: "center", flexDirection: "row", flexShrink: 1, gap: 6 },
  todayTitle: { fontSize: 12, fontWeight: "600" },
  todayActions: { alignItems: "center", flexDirection: "row", gap: 8 },
  settleAll: { borderRadius: 6, borderWidth: 1, paddingHorizontal: 7, paddingVertical: 2 },
  settleAllText: { fontSize: 11.5, fontWeight: "600" },
  todayDetail: { fontSize: 11.5, lineHeight: 15, marginTop: 2 },
  freshDot: { borderRadius: 3.5, height: 7, width: 7 },
  fold: { alignItems: "center", borderRadius: 10, flexDirection: "row", justifyContent: "space-between", marginTop: 4, paddingHorizontal: 10, paddingVertical: 9 },
  foldText: { flex: 1, minWidth: 0 },
  foldLabel: { flexShrink: 0, fontSize: 12, fontWeight: "600" },
  foldPreview: { flexShrink: 1, fontSize: 12 },
  chev: { alignItems: "center", flexDirection: "row", gap: 4 },
  visuallyHidden: { height: 1, overflow: "hidden", position: "absolute", width: 1, opacity: 0 },
  offlineBar: { alignItems: "center", borderRadius: 8, flexDirection: "row", gap: 6, marginHorizontal: 4, marginVertical: 6, paddingHorizontal: 10, paddingVertical: 5 },
  offlineText: { flex: 1, fontSize: 12, minWidth: 0 },
  phoneLenses: { marginHorizontal: -TriageGeometry.listGutter, paddingTop: 8 },
  phoneSearch: { flexDirection: "row", paddingBottom: 6, paddingHorizontal: 8, paddingTop: 14 },
  lensNote: { fontWeight: "600", paddingHorizontal: 18, paddingTop: 10 },
  group: { flexDirection: "row", justifyContent: "space-between", paddingBottom: 6, paddingHorizontal: 18, paddingTop: 14 },
  groupLabel: { fontSize: 11.5 },
  // Three tabular digits wide, so a count that grows while pages load (9, 42, 261) never moves.
  groupCount: { fontSize: 11.5, fontVariant: ["tabular-nums"], minWidth: "3ch", textAlign: "right" } as object,
  badge: { alignItems: "center", borderRadius: 8, borderWidth: 1.5, height: 16, justifyContent: "center", minWidth: 16, paddingHorizontal: 3, position: "absolute", right: -3, top: -3 },
  badgeText: { fontSize: 10, fontVariant: ["tabular-nums"], fontWeight: "700" },
  empty: {
    alignItems: "center",
    paddingHorizontal: 24,
    paddingTop: 36,
  },
  emptyText: {
    fontSize: 15,
    textAlign: "center",
  },
});
