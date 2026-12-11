import Ionicons from "@expo/vector-icons/Ionicons";
import { tiebreakLabel, type HandleTiebreak } from "@shared/address";
import { settleActionFor } from "@shared/chat-state";
import { conversationRoute } from "@shared/imessage";
import { platformBadge, sourceLabel } from "@shared/platform-profile";
import type { ChatSummary } from "@shared/types";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Reanimated, {
  ReduceMotion,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue,
} from "react-native-reanimated";

import { useChatActions } from "@/hooks/use-chat-actions";
import { useLayoutMode } from "@/hooks/use-layout-mode";
import { useRowSettle } from "@/hooks/use-triage-actions";
import { markOpenStart } from "@/lib/open-timing";
import { usePendingSends } from "@/lib/pending-sends";
import { useTheme } from "@/hooks/use-theme";
import { Springs } from "@/constants/springs";
import { TriageGeometry } from "@/constants/triage-theme";
import { markChatRead, markChatUnread } from "@/lib/chat-actions";
import { pressAnchor } from "@/lib/action-sheet";
import { formatListTimestamp } from "@/lib/format";
import { AGENT_ATTENTION, agentStatusLine, draftPreview, talkDue, talkLine, talkWhen } from "@/lib/inbox-model";
import { compactAge } from "@/lib/turn-age";
import { rowChip, type RowChip } from "@/lib/row-chip";
import { RowAge } from "./conversations/row-age";
import { ROW_SIGNAL_SIZE, UNREAD_DOT_SIZE, rowSignal } from "@/lib/row-signal";
import { skipToday } from "@/lib/later";
import { SWIPE_THRESHOLD } from "@/lib/row-swipe";
import { hapticCommit } from "@/lib/haptics";
import { useWebContextMenu } from "@/lib/use-web-context-menu";

import { ChatAvatar } from "./avatar";
import { HandleIcon, SourceIcon } from "./service-label";
import { RowPan } from "./lazy-surfaces";

/** The Agents lens status word's color: the attention's own, so the line reads like the badge. */
const STATUS_COLOR = {
  needs_you: "turn",
  failed: "destructive",
  ready: "accent",
  working: "textSecondary",
  open: "textTertiary",
} as const satisfies Record<NonNullable<ChatSummary["agent"]>["attention"], keyof ReturnType<typeof useTheme>>;

/** The trailing slot: the unread dot, or nothing. The slot keeps its width so the hover More button lands in place. */
function RowSignal({ dot }: { readonly dot: boolean }): React.JSX.Element {
  const theme = useTheme();
  return (
    <View aria-hidden style={styles.signal}>
      {dot ? <View testID="unread-dot" style={[styles.unreadDot, { backgroundColor: theme.accent }]} /> : null}
    </View>
  );
}

/** One tinted chip at the head of the preview line: the agent's state, or where Later left the conversation. */
function PreviewChip({ chip, compact }: { readonly chip: RowChip; readonly compact: boolean }): React.JSX.Element {
  const theme = useTheme();
  const color = chip.tone === "neutral" ? theme.textSecondary : theme[chip.tone];
  return (
    <Text testID="row-chip" style={[styles.chip, { color, backgroundColor: chip.tone === "neutral" ? theme.field : `${color}24`, fontSize: compact ? 11 : 13 }]}>
      <Ionicons name={chip.icon} size={compact ? 10 : 12} color={color} />
      {` ${chip.label}`}
    </Text>
  );
}

/**
 * The block under a phone row while it is dragged. It sits flush and square:
 * a quiet gray icon until the threshold, then the action's fill and label.
 */
function SwipeAction({
  offset,
  side,
  icon,
  label,
  armedFill,
}: {
  offset: SharedValue<number>;
  side: "left" | "right";
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  armedFill: string;
}): React.JSX.Element {
  const theme = useTheme();
  const [armed, setArmed] = useState(false);
  useAnimatedReaction(
    () => (side === "right" ? -offset.value : offset.value) >= SWIPE_THRESHOLD,
    (now, before) => {
      if (now !== before) runOnJS(setArmed)(now);
    },
  );
  const block = useAnimatedStyle(() => {
    const width = Math.max(0, side === "right" ? -offset.value : offset.value);
    return { width };
  });
  const color = armed ? theme.onSwipe : theme.onSwipeIdle;
  return (
    <Reanimated.View
      aria-hidden
      style={[
        styles.swipeBlock,
        side === "right" ? styles.swipeRight : styles.swipeLeft,
        { backgroundColor: armed ? armedFill : theme.swipeIdle },
        block,
      ]}
    >
      <View style={styles.swipeContent}>
        <Ionicons name={icon} size={22} color={color} />
        {armed ? <Text numberOfLines={1} style={[styles.swipeLabel, { color }]}>{label}</Text> : null}
      </View>
    </Reanimated.View>
  );
}

function ChatRowInner({
  chat,
  handle,
  personal = false,
  boldUnread = false,
  selected,
  keyboardFocused = false,
  onOpen,
  agentLens = false,
  talkLens = false,
  today,
  leaving = false,
  testID = "conversation-row",
}: {
  chat: ChatSummary;
  /** The handle that separates this row from another of the same name on the same service. */
  handle?: HandleTiebreak;
  /** A thread in the personal mailbox rather than the work one. */
  personal?: boolean;
  /** A lens that already means unread or attention: unread shows as a semibold name, not the dot. */
  boldUnread?: boolean;
  selected: boolean;
  /** Glide-mode cursor: the blue ring on the selected row while the keyboard drives the list. */
  keyboardFocused?: boolean;
  onOpen: (chat: ChatSummary) => void;
  /** The Agents lens: the row also shows the agent chat's title and status, and its time is the agent's. */
  agentLens?: boolean;
  /** The To talk to lens: the row shows the first talk item's why and the earliest due date. */
  talkLens?: boolean;
  /** The Today lens: a rank column (empty for New since) and the build's one-line reason. */
  today?: { rank: number | null; reason: string | null };
  /** Folding out of the list. */
  leaving?: boolean;
  /** Mail's rows answer to their own id: the phone keeps Mail's tab mounted beside the Messages list. */
  testID?: string;
}) {
  const theme = useTheme();
  const { wide: compact } = useLayoutMode();
  const { openMenu } = useChatActions(compact);
  const settle = useRowSettle(chat);
  const [hovered, setHovered] = useState(false);
  const [focusedWithin, setFocusedWithin] = useState(false);
  const [settleHovered, setSettleHovered] = useState(false);
  const [moreHovered, setMoreHovered] = useState(false);
  const actionsVisible = compact && (hovered || focusedWithin || keyboardFocused);
  const last = chat.lastMessage;
  // A send of this session's that did not go out marks the row until it is retried or discarded.
  const sendFailed = usePendingSends(chat.conversationId).some((m) => m.sendState === "failed" || m.sendState === "notSent");
  // One rule for the chip and the swipe alike: the row offers Settle exactly
  // when the toggle has something to do, whatever lens the list is showing.
  const settleAction = settleActionFor(chat);
  const settleOffered = settleAction !== "none";
  const settleLabel = settleAction === "unsettle" ? "Un-settle" : "Settle";
  const draft = chat.draft ? draftPreview(chat.draft) : null;
  const replies = chat.thread ? `Thread, ${chat.thread.replyCount} ${chat.thread.replyCount === 1 ? "reply" : "replies"} · ` : "";
  const snippet = draft ? `${draft.label}: ${draft.body}` : last
    ? `${replies}${last.isFromMe ? "You: " : chat.isGroup && last.senderName && last.senderName !== chat.displayName ? `${last.senderName.split(" ")[0]}: ` : ""}${
        // An email's line breaks would spend its one preview line on "Hi Sam,".
        (chat.subject ? last.text.replace(/\s+/g, " ").trim() : last.text) || (last.hasAttachments ? "Attachment" : "")
      }`
    : "";

  const talk = talkLens ? chat.talk : undefined;
  const talkLate = talk?.due !== undefined && talkWhen(talk.due, Date.now()) === "Overdue";
  const agent = agentLens ? chat.agent : undefined;
  const status = agent ? agentStatusLine(agent) : null;
  const chats = agent && agent.openCount > 1 ? ` · ${agent.openCount} chats` : "";
  const spoken = agent && status ? [`${agent.title}${chats}`, status.word ? `${status.word}, ${status.text}` : status.text]
    : talk ? [talkLine(talk), talk.due ? `${talkLate ? "overdue since" : "due"} ${talkDue(talk.due)}` : null]
    : [snippet, last ? formatListTimestamp(last.dateCreated) : null];
  if (today?.rank != null) spoken.unshift(`number ${today.rank} today`);
  if (today?.reason) spoken.push(today.reason);
  const source = platformBadge(conversationRoute(chat));
  const chip = rowChip(chat, { agentLens });
  const signal = rowSignal(chat, { boldUnread });
  spoken.push(sourceLabel(source, personal), handle ? tiebreakLabel(handle) : null);

  const contextRef = useWebContextMenu<typeof Pressable>((anchor) => openMenu(chat, anchor));

  // DOM hover and focus-within keep the trailing actions present while the
  // pointer or keyboard moves from the row into one of its child buttons.
  const rowRef = useCallback((instance: unknown) => {
    const detachContext = contextRef(instance as typeof Pressable | null);
    if (Platform.OS !== "web" || !instance) return detachContext;
    const node = instance as HTMLElement;
    if (typeof node.addEventListener !== "function") return detachContext;
    const enter = () => setHovered(true);
    const leave = () => setHovered(false);
    const focusIn = () => setFocusedWithin(true);
    const focusOut = (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node) || !node.contains(event.relatedTarget)) {
        setFocusedWithin(false);
      }
    };
    node.addEventListener("mouseenter", enter);
    node.addEventListener("mouseleave", leave);
    node.addEventListener("focusin", focusIn);
    node.addEventListener("focusout", focusOut);
    return () => {
      if (typeof detachContext === "function") detachContext();
      node.removeEventListener("mouseenter", enter);
      node.removeEventListener("mouseleave", leave);
      node.removeEventListener("focusin", focusIn);
      node.removeEventListener("focusout", focusOut);
    };
  }, [contextRef]);

  // The row buzzes once as a phone swipe arms; dragging back under the threshold disarms.
  const offset = useSharedValue(0);
  const dragging = useSharedValue(false);
  const toggleRead = (): void => {
    if (chat.flags.unread) markChatRead(chat);
    else markChatUnread(chat);
  };
  useAnimatedReaction(
    () => Math.abs(offset.value) >= SWIPE_THRESHOLD && dragging.value,
    (armed, wasArmed) => {
      if (armed && wasArmed === false) runOnJS(hapticCommit)();
    },
  );
  // A committed swipe waits for its change: a row that leaves the list folds away still slid out, and one that stays
  // slides home when it re-renders. Springing home on release showed a settled row back in place before it folded.
  const slideHome = useCallback(() => {
    if (!dragging.value && offset.value !== 0) offset.value = withSpring(0, { ...Springs.smooth, reduceMotion: ReduceMotion.System });
  }, [dragging, offset]);
  // A recycled cell that takes another conversation starts home, not slid out where the last one was let go.
  const slidFor = useRef(chat.conversationId);
  useEffect(() => {
    if (slidFor.current !== chat.conversationId) {
      slidFor.current = chat.conversationId;
      offset.value = 0;
    } else if (!leaving) slideHome();
  }, [chat, leaving, slideHome, offset]);
  // In Today a right swipe pushes an open row to tomorrow; elsewhere it toggles read.
  const skips = today !== undefined && (chat.flags.unresponded || chat.flags.waiting);
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }));

  const fill = selected ? theme.rowSelected : hovered || focusedWithin ? theme.rowHover : "transparent";

  const row = (
    <Pressable
      testID={testID}
      ref={rowRef as never}
      role="button"
      // The dot is drawn, so unread has to be spoken here too.
      aria-label={[chat.displayName, chat.subject, sendFailed ? "not delivered" : null, chat.flags.unread || chat.unreadCount > 0 ? "unread" : null, chat.agent ? AGENT_ATTENTION[chat.agent.attention].spoken : null, ...spoken].filter(Boolean).join(", ")}
      aria-selected={selected}
      onPress={() => onOpen(chat)}
      onPressIn={() => markOpenStart(chat.conversationId)}
      onLongPress={() => openMenu(chat)}
      style={({ pressed }) => [
        styles.row,
        compact ? styles.rowWide : styles.rowPhone,
        today && compact ? styles.rowToday : null,
        { backgroundColor: pressed && !selected ? theme.rowSelected : fill },
        // Drawn inside the pill so the neighbor never clips it, and no content shifts.
        keyboardFocused && ({ outlineColor: theme.focusRing, outlineStyle: "solid", outlineWidth: 2, outlineOffset: -2 } as object),
      ]}
    >
      {today ? (
        <Text testID="today-rank" style={[styles.rank, { color: theme.textTertiary, paddingTop: compact ? 2 : 0 }]}>{today.rank ?? ""}</Text>
      ) : null}
      <View style={today && compact ? styles.todayAvatar : null}>
        <ChatAvatar chat={chat} size={compact ? 32 : 44} />
      </View>
      <View style={styles.content}>
        <View style={styles.topLine}>
          <View style={styles.nameGroup}>
            <Text numberOfLines={1} style={[styles.name, { color: theme.text, fontSize: compact ? 13 : 17 }, boldUnread && signal !== "bold" && styles.nameRead]}>
              {chat.displayName}
            </Text>
            <SourceIcon badge={source} personal={personal} size={compact ? 12 : 14} decorative />
            {handle ? <HandleIcon tiebreak={handle} size={compact ? 12 : 14} decorative /> : null}
            {/* Private CRM layer (favorite/priority). Mirrors the star on favorited contacts. */}
            {chat.crm?.is_favorite && (
              <Ionicons name="star" size={12} color={theme.textTertiary} accessibilityLabel="Favorite" style={styles.favoriteStar} />
            )}
          </View>
          {/* Trailing slot: the time, or the hover actions on desktop. */}
          <View style={compact ? styles.timeSlot : null}>
            {compact && actionsVisible && settleOffered ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${settleLabel} ${chat.displayName}`}
                // One tab stop per row: ⌘E settles the focused row, so these stay pointer-only.
                tabIndex={-1}
                onPress={(event) => { event.stopPropagation(); settle(); }}
                onHoverIn={() => setSettleHovered(true)}
                onHoverOut={() => setSettleHovered(false)}
                hitSlop={5}
                style={({ pressed }) => [
                  styles.inlineSettle,
                  settleHovered && !pressed && { backgroundColor: theme.rowHover },
                  pressed && { backgroundColor: theme.rowSelected },
                ]}
              >
                <Ionicons name={settleAction === "unsettle" ? "arrow-undo-outline" : "checkmark"} size={13} color={settleHovered ? theme.text : theme.textSecondary} />
                <Text numberOfLines={1} style={[styles.inlineSettleText, { color: settleHovered ? theme.text : theme.textSecondary }]}>{settleLabel}</Text>
              </Pressable>
            ) : talk?.due ? (
              <Text style={[styles.time, { color: talkLate ? theme.destructive : theme.textTertiary, fontSize: compact ? 12 : 15 }, talkLate && styles.late]}>{talkDue(talk.due)}</Text>
            ) : agent ? (
              <Text style={[styles.time, { color: theme.textTertiary, fontSize: compact ? 12 : 15 }]}>{compactAge(Date.now() - agent.activityAt)}</Text>
            ) : last ? (
              <Text style={[styles.time, { color: theme.textTertiary, fontSize: compact ? 12 : 15 }]}>
                <RowAge chat={chat} />
              </Text>
            ) : null}
          </View>
        </View>
        {agent ? (
          <Text numberOfLines={1} style={[styles.agentTitle, { color: theme.text, fontSize: compact ? 12.5 : 15, lineHeight: compact ? 17 : 20 }]}>
            {agent.title}
            {chats ? <Text style={[styles.agentChats, { color: theme.textTertiary }]}>{chats}</Text> : null}
          </Text>
        ) : null}
        {chat.subject ? (
          <Text numberOfLines={1} style={[styles.subject, { color: theme.text, fontSize: compact ? 12.5 : 15, lineHeight: compact ? 17 : 20 }]}>
            {chat.subject}
          </Text>
        ) : null}
        <View style={styles.messageRow}>
          {sendFailed ? (
            <Ionicons testID="row-send-failed" name="alert-circle" size={compact ? 14 : 17} color={theme.destructive} style={styles.sendFailed} />
          ) : null}
          <Text
            numberOfLines={chat.subject ? 1 : 2}
            style={[styles.messagePreview, { color: theme.textSecondary, fontSize: compact ? 12.5 : 15, lineHeight: compact ? 17 : 20 }]}
          >
            {chip ? <PreviewChip chip={chip} compact={compact} /> : null}
            {chip ? " " : null}
            {agent && status ? (
              <>
                {status.word ? <Text style={[styles.statusWord, { color: theme[STATUS_COLOR[agent.attention]] }]}>{status.word}</Text> : null}
                {status.word && status.text ? ` · ${status.text}` : status.text}
              </>
            ) : talk ? talkLine(talk) : draft ? (
              <>
                <Text style={{ color: theme.turn, fontWeight: "600" }}>
                  {chat.draft?.source === "agent" ? <Ionicons name="sparkles" size={compact ? 11 : 13} color={theme.turn} /> : null}
                  {chat.draft?.source === "agent" ? " " : ""}{draft.label}
                </Text>
                {draft.body ? ` ${draft.body}` : ""}
              </>
            ) : snippet}
          </Text>
          {compact && actionsVisible ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`More actions for ${chat.displayName}`}
              tabIndex={-1}
              onPress={(event) => {
                event.stopPropagation();
                openMenu(chat, { ...pressAnchor(event), align: "end" });
              }}
              onHoverIn={() => setMoreHovered(true)}
              onHoverOut={() => setMoreHovered(false)}
              hitSlop={6}
              style={({ pressed }) => [
                styles.inlineMore,
                moreHovered && !pressed && { backgroundColor: theme.rowHover },
                pressed && { backgroundColor: theme.rowSelected },
              ]}
            >
              <Ionicons name="ellipsis-horizontal" size={16} color={moreHovered ? theme.text : theme.textSecondary} />
            </Pressable>
          ) : (
            <View style={styles.messageSignal}>
              <RowSignal dot={signal === "dot"} />
            </View>
          )}
        </View>
        {today?.reason ? (
          <Text testID="today-reason" numberOfLines={1} style={[styles.reason, { color: theme.textTertiary, fontSize: compact ? 11 : 13, lineHeight: compact ? 15 : 18 }]}>{today.reason}</Text>
        ) : null}
      </View>
    </Pressable>
  );

  if (compact) return <View style={styles.gap}>{row}</View>;

  return (
    <View style={[styles.gap, styles.swipeHost]}>
      <SwipeAction
        offset={offset}
        side="left"
        icon={skips ? "arrow-forward-outline" : chat.flags.unread ? "mail-open-outline" : "radio-button-on-outline"}
        label={skips ? "Tomorrow" : chat.flags.unread ? "Mark read" : "Mark unread"}
        armedFill={theme.swipeUnread}
      />
      {settleOffered ? (
        <SwipeAction
          offset={offset}
          side="right"
          icon={settleAction === "unsettle" ? "arrow-undo-outline" : "checkmark"}
          label={settleLabel}
          armedFill={theme.swipeSettle}
        />
      ) : null}
      <RowPan offset={offset} dragging={dragging} settleOffered={settleOffered} onSettle={settle} onToggleRead={skips ? () => skipToday(chat) : toggleRead}>
        <Reanimated.View style={[styles.slide, { backgroundColor: theme.background }, slide]}>{row}</Reanimated.View>
      </RowPan>
    </View>
  );
}

/**
 * Plain shallow memo. This only pays off because chat-store reconciles object
 * identity on refetch — without that every row would see a "new" chat each
 * poll. Deliberately not a hand-listed field comparator: that silently rots
 * the moment ChatSummary grows a field.
 */
export const ChatRow = memo(ChatRowInner);

const styles = StyleSheet.create({
  gap: { marginBottom: TriageGeometry.rowGap },
  // Square and full-bleed while dragging: the swipe host cancels the list's
  // 8px gutter so the action block reaches the screen edge.
  swipeHost: { marginHorizontal: -TriageGeometry.listGutter, overflow: "hidden" },
  slide: { paddingHorizontal: TriageGeometry.listGutter },
  row: {
    alignItems: "flex-start",
    flexDirection: "row",
  },
  rowWide: {
    borderRadius: TriageGeometry.rowRadius,
    gap: 10,
    paddingBottom: 10,
    paddingHorizontal: 10,
    paddingTop: 9,
  },
  // The rank column takes the left padding, as in the Today mock.
  rowToday: { gap: 8, paddingLeft: 4 },
  late: { fontWeight: "600" },
  todayAvatar: { marginRight: 4 },
  rowPhone: {
    alignItems: "center",
    borderRadius: TriageGeometry.rowRadiusMobile,
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  content: {
    flex: 1,
    minWidth: 0,
  },
  topLine: {
    alignItems: "baseline",
    flexDirection: "row",
    gap: 8,
  },
  nameGroup: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: 5,
    minWidth: 0,
  },
  name: {
    flexShrink: 1,
    fontWeight: "600",
    minWidth: 0,
  },
  nameRead: { fontWeight: "400" },
  chip: { borderRadius: 4, fontWeight: "600", paddingHorizontal: 4 },
  time: {
    flexShrink: 0,
    fontVariant: ["tabular-nums"],
  },
  favoriteStar: {
    flexShrink: 0,
  },
  agentTitle: {
    fontWeight: "600",
    marginTop: 1,
  },
  subject: {
    marginTop: 1,
  },
  agentChats: {
    fontWeight: "500",
  },
  statusWord: {
    fontWeight: "600",
  },
  messageRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 7,
    marginTop: 1,
  },
  // Today's rank and reason are context, not signal: tertiary ink, dimmed further.
  rank: {
    fontSize: 11,
    fontVariant: ["tabular-nums"],
    opacity: 0.6,
    textAlign: "right",
    width: 16,
  },
  reason: { marginTop: 2, opacity: 0.8 },
  messageSignal: {
    alignSelf: "flex-start",
  },
  sendFailed: { marginTop: 1.5 },
  messagePreview: {
    flex: 1,
    minWidth: 0,
  },
  timeSlot: {
    alignItems: "flex-end",
    flexShrink: 0,
    justifyContent: "center",
    minWidth: 22,
  },
  inlineSettle: {
    alignItems: "center",
    borderRadius: 6,
    flexDirection: "row",
    gap: 3,
    justifyContent: "center",
    // Bleeds past the 13px text box so the hover fill has room without shifting the row.
    marginHorizontal: -5,
    marginVertical: -3,
    paddingHorizontal: 5,
    paddingVertical: 3,
  },
  inlineSettleText: {
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 14,
  },
  inlineMore: {
    alignItems: "center",
    borderRadius: ROW_SIGNAL_SIZE / 2,
    flexShrink: 0,
    height: ROW_SIGNAL_SIZE,
    justifyContent: "center",
    width: ROW_SIGNAL_SIZE,
  },
  signal: {
    alignItems: "center",
    borderRadius: ROW_SIGNAL_SIZE / 2,
    flexShrink: 0,
    height: ROW_SIGNAL_SIZE,
    justifyContent: "center",
    width: ROW_SIGNAL_SIZE,
  },
  unreadDot: {
    borderRadius: UNREAD_DOT_SIZE / 2,
    height: UNREAD_DOT_SIZE,
    width: UNREAD_DOT_SIZE,
  },
  swipeBlock: {
    bottom: 0,
    justifyContent: "center",
    overflow: "hidden",
    position: "absolute",
    top: 0,
  },
  swipeLeft: { alignItems: "flex-start", left: 0 },
  swipeRight: { alignItems: "flex-end", right: 0 },
  swipeContent: { alignItems: "center", flexDirection: "row", gap: 10, paddingHorizontal: 30 },
  swipeLabel: { fontSize: 16, fontWeight: "600" },
});
