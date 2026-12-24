import Ionicons from "@expo/vector-icons/Ionicons";
import { todayWindow } from "@shared/today";
import type { ConversationId } from "@shared/types";
import { useQuery } from "convex/react";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { Radius, Space } from "@/constants/tokens";
import { useTheme } from "@/hooks/use-theme";
import { useTypeRamp } from "@/hooks/use-type";
import { webStore } from "@/lib/chat-snapshot";
import { talkItemsApi } from "@/lib/convex-api";
import { talkDue } from "@/lib/inbox-model";
import { markTalkItemsDone } from "@/lib/talk-actions";

const foldKey = (conversationId: ConversationId) => `imsg.talkStrip.${conversationId}`;

/**
 * What Milad owes this conversation, from the bots' talk items, under the thread header. Starts open when anything
 * is due today or overdue; a fold or unfold is remembered per conversation on this device.
 */
export function TalkStrip({ conversationId, name }: { readonly conversationId: ConversationId; readonly name: string | undefined }) {
  const theme = useTheme();
  const type = useTypeRamp();
  const strip = useQuery(talkItemsApi.forConversation, { conversationId });
  const [stored, setStored] = useState(() => webStore()?.getItem(foldKey(conversationId)) ?? null);
  if (!strip?.items.length) return null;
  const { items, hasAgentDraft } = strip;
  const today = todayWindow(Date.now()).day;
  const late = (due: string | undefined) => due !== undefined && due < today;
  const open = stored === null ? items.some((item) => item.due !== undefined && item.due <= today) : stored === "open";
  const toggle = () => {
    const next = open ? "closed" : "open";
    setStored(next);
    webStore()?.setItem(foldKey(conversationId), next);
  };
  const due = items[0]!.due;
  const done = (ids: (typeof items)[number]["_id"][]) => void markTalkItemsDone(ids).catch(() => undefined);
  const small = { fontSize: type.secondary, color: theme.textSecondary };

  return (
    <View testID="talk-strip" style={[styles.strip, { backgroundColor: theme.backgroundElement, borderColor: theme.divider }]}>
      <View style={styles.top}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${open ? "Hide" : "Show"} ${items.length} talk ${items.length === 1 ? "item" : "items"}`}
          aria-expanded={open}
          onPress={toggle}
          style={styles.toggle}
        >
          <Ionicons name={open ? "chevron-down" : "chevron-forward"} size={14} color={theme.textSecondary} />
          <Text numberOfLines={1} style={[styles.title, { color: theme.text, fontSize: type.body }]}>
            {`${items.length} open${name ? ` with ${name}` : ""}`}
          </Text>
          {due ? (
            <Text style={[small, late(due) && { color: theme.destructive }]}>{`${items.length > 1 ? "oldest due" : "due"} ${talkDue(due)}`}</Text>
          ) : null}
          {hasAgentDraft ? <Text style={[styles.chip, small, { color: theme.accent, borderColor: theme.accent }]}>● draft in composer</Text> : null}
        </Pressable>
        {open && items.length > 1 ? (
          <StripButton label="Done all" accessibilityLabel={`Done with all ${items.length} talk items`} onPress={() => done(items.map((item) => item._id))} />
        ) : null}
      </View>
      {open ? items.map((item) => (
        <View key={item._id} testID="talk-item" style={[styles.item, { borderTopColor: theme.divider }]}>
          <Text style={[styles.why, { color: theme.text, fontSize: type.body }]}>{item.why}</Text>
          {item.points?.map((point, index) => (
            <Text key={index} style={[small, styles.point]}>{`• ${point}`}</Text>
          ))}
          <View style={styles.meta}>
            <Text style={[styles.chip, small, { borderColor: theme.divider, backgroundColor: theme.background }]}>{item.bot}</Text>
            <Text style={small}>{item.itemId}</Text>
            {item.due ? <Text style={[small, late(item.due) && { color: theme.destructive }]}>{`due ${talkDue(item.due)}`}</Text> : null}
            <View style={styles.spacer} />
            <StripButton label="Done" accessibilityLabel={`Done: ${item.why}`} onPress={() => done([item._id])} />
          </View>
        </View>
      )) : null}
    </View>
  );
}

function StripButton({ label, accessibilityLabel, onPress }: { readonly label: string; readonly accessibilityLabel: string; readonly onPress: () => void }) {
  const theme = useTheme();
  const type = useTypeRamp();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      hitSlop={6}
      style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [
        styles.button, { borderColor: theme.divider, backgroundColor: pressed ? theme.rowSelected : hovered ? theme.rowHover : theme.background },
      ]}
    >
      <Text style={{ color: theme.text, fontSize: type.secondary }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  strip: { borderRadius: Radius.md, borderWidth: StyleSheet.hairlineWidth, marginHorizontal: Space.lg, marginTop: Space.md, overflow: "hidden" },
  top: { alignItems: "center", flexDirection: "row", gap: Space.md, paddingHorizontal: Space.lg, paddingVertical: Space.md },
  toggle: { alignItems: "center", flex: 1, flexDirection: "row", gap: Space.sm, minWidth: 0 },
  title: { flexShrink: 1, fontWeight: "600" },
  item: { borderTopWidth: StyleSheet.hairlineWidth, gap: Space.xxs, paddingHorizontal: Space.lg, paddingVertical: Space.md },
  why: { fontWeight: "500" },
  point: { paddingLeft: Space.sm },
  meta: { alignItems: "center", flexDirection: "row", gap: Space.md, marginTop: Space.xxs },
  chip: { borderRadius: Radius.full, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden", paddingHorizontal: Space.sm },
  spacer: { flex: 1 },
  button: { borderRadius: Radius.sm, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: Space.md, paddingVertical: Space.xxs },
});
