import Ionicons from "@expo/vector-icons/Ionicons";
import { formatAddress } from "@shared/address";
import { todayWindow } from "@shared/today";
import { router } from "expo-router";
import { useState, type JSX } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { PersonAvatar } from "@/components/avatar";
import { ContactsButton } from "@/components/contacts-ui";
import { deferred } from "@/components/lazy-surfaces";
import { Radius, Space } from "@/constants/tokens";
import { TriageGeometry } from "@/constants/triage-theme";
import { useLayoutMode } from "@/hooks/use-layout-mode";
import { useTheme } from "@/hooks/use-theme";
import { talkItemsApi } from "@/lib/convex-api";
import { headerFace } from "@/lib/header-font";
import { convexClient } from "@/lib/identity";
import { talkDue, type OpenTalkPerson } from "@/lib/inbox-model";
import { showToast } from "@/lib/toast";

export { TalkPersonRow } from "./talk-person-row";

type TalkItemId = OpenTalkPerson["items"][number]["_id"];

const TalkEmailComposer = deferred(
  () => import("@/components/mail-workspace").then((m) => m.TalkEmailComposer),
  () => <></>,
);

/**
 * Detail view for a person-only talk entry (someone Milad owes a conversation to who does not have a Comma thread yet).
 * Shown in the right pane on wide layouts and full-screen on narrow layouts.
 */
export function TalkPersonDetail({
  person,
  onClose,
}: {
  readonly person: OpenTalkPerson;
  /** Narrow/phone layouts show a back button to return to the To talk to list. */
  readonly onClose?: () => void;
}): JSX.Element {
  const theme = useTheme();
  const { wide } = useLayoutMode();
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [composingEmail, setComposingEmail] = useState(false);
  const today = todayWindow(Date.now()).day;
  const isOverdue = (due: string | undefined) => due !== undefined && due < today;

  const startChat = () => {
    if (!person.phone) return;
    router.push({ pathname: "/new-chat", params: { address: person.phone } });
  };

  const markDone = async (ids: TalkItemId[]) => {
    if (ids.length === 0) return;
    setBusyIds((current) => {
      const next = new Set(current);
      for (const id of ids) next.add(id);
      return next;
    });
    try {
      await convexClient.mutation(talkItemsApi.markDone, { ids });
    } catch {
      showToast("Couldn't mark done. Try again.");
    } finally {
      setBusyIds((current) => {
        const next = new Set(current);
        for (const id of ids) next.delete(id);
        return next;
      });
    }
  };

  const allBusy = person.items.every((item) => busyIds.has(item._id));

  return (
    <View testID="talk-person-detail" style={[styles.root, { backgroundColor: theme.thread }]}>
      <View style={[styles.topBar, { borderBottomColor: theme.divider }]}>
        {onClose ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to To talk to"
            onPress={onClose}
            hitSlop={8}
            style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [
              styles.backButton,
              (hovered || pressed) && { backgroundColor: theme.rowHover },
            ]}
          >
            <Ionicons aria-hidden name="chevron-back" size={18} color={theme.text} />
            <Text style={[styles.backLabel, { color: theme.text }]}>To talk to</Text>
          </Pressable>
        ) : (
          <>
            <Text style={[styles.crumb, { color: theme.textSecondary }]}>To talk to</Text>
            <Text style={[styles.slash, { color: theme.textTertiary }]}>/</Text>
            <Text numberOfLines={1} style={[styles.topTitle, { color: theme.text }]}>{person.displayName}</Text>
          </>
        )}
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.column, wide ? styles.columnWide : styles.columnPhone]}
      >
        <View style={styles.identityBlock}>
          <View style={styles.identityHeader}>
            <PersonAvatar
              address={person.phone ?? person.email ?? null}
              name={person.displayName}
              size={wide ? 56 : 52}
              photoUrl={null}
            />
            <View style={styles.identityText}>
              <Text accessibilityRole="header" style={[styles.name, { color: theme.text }]}>
                {person.displayName}
              </Text>
              <Text style={[styles.statusLine, { color: theme.textTertiary }]}>
                No conversation yet
              </Text>
            </View>
          </View>

          {(person.phone || person.email) ? (
            <View style={styles.handles}>
              {person.phone ? (
                <View style={styles.handleItem}>
                  <Ionicons aria-hidden name="call-outline" size={14} color={theme.textSecondary} />
                  <Text selectable style={[styles.handleText, { color: theme.textSecondary }]}>
                    {formatAddress(person.phone)}
                  </Text>
                </View>
              ) : null}
              {person.email ? (
                <View style={styles.handleItem}>
                  <Ionicons aria-hidden name="mail-outline" size={14} color={theme.textSecondary} />
                  <Text selectable style={[styles.handleText, { color: theme.textSecondary }]}>
                    {person.email}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}

          {(person.phone || person.email) ? (
            <View style={styles.actions}>
              {person.phone ? (
                <ContactsButton
                  testID="talk-start-chat"
                  label="Start chat"
                  icon="chatbubble-outline"
                  tone="primary"
                  onPress={startChat}
                />
              ) : null}
              {person.email ? (
                <ContactsButton
                  testID="talk-email"
                  label="Email"
                  icon="mail-outline"
                  tone={person.phone ? "secondary" : "primary"}
                  onPress={() => setComposingEmail(true)}
                />
              ) : null}
            </View>
          ) : null}
        </View>

        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text accessibilityRole="header" style={[styles.sectionTitle, { color: theme.textSecondary }]}>
              {`${person.items.length} open talk ${person.items.length === 1 ? "item" : "items"}`}
            </Text>
            {person.items.length > 1 ? (
              <DoneButton
                label="Done all"
                disabled={allBusy}
                onPress={() => void markDone(person.items.map((item) => item._id))}
              />
            ) : null}
          </View>

          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.divider }]}>
            {person.items.map((item, index) => {
              const late = isOverdue(item.due);
              const busy = busyIds.has(item._id);
              return (
                <View
                  key={item._id}
                  testID="talk-person-item"
                  style={[
                    styles.item,
                    index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.divider },
                  ]}
                >
                  <View style={styles.itemTop}>
                    <Text style={[styles.why, { color: theme.text }]}>{item.why}</Text>
                    <DoneButton
                      testID="talk-item-done"
                      label="Done"
                      disabled={busy}
                      onPress={() => void markDone([item._id])}
                    />
                  </View>

                  {item.points?.length ? (
                    <View style={styles.points}>
                      {item.points.map((point, pointIndex) => (
                        <View key={pointIndex} style={styles.pointRow}>
                          <Text style={[styles.bullet, { color: theme.textTertiary }]}>•</Text>
                          <Text style={[styles.pointText, { color: theme.textSecondary }]}>{point}</Text>
                        </View>
                      ))}
                    </View>
                  ) : null}

                  <View style={styles.meta}>
                    <View style={[styles.botChip, { backgroundColor: theme.backgroundElement, borderColor: theme.divider }]}>
                      <Text style={[styles.botText, { color: theme.textSecondary }]}>{item.bot}</Text>
                    </View>
                    {item.due ? (
                      <View style={styles.dueRow}>
                        <Ionicons
                          aria-hidden
                          name="calendar-outline"
                          size={12}
                          color={late ? theme.destructive : theme.textTertiary}
                        />
                        <Text style={[styles.dueText, { color: late ? theme.destructive : theme.textSecondary }, late && styles.dueLate]}>
                          {`${late ? "Overdue · " : "Due "}${talkDue(item.due)}`}
                        </Text>
                      </View>
                    ) : null}
                    <Text style={[styles.itemId, { color: theme.textTertiary }]}>{item.itemId}</Text>
                  </View>
                </View>
              );
            })}
          </View>
        </View>
      </ScrollView>
      {composingEmail && person.email ? (
        <TalkEmailComposer
          target={{ address: person.email, name: person.displayName }}
          onClose={() => setComposingEmail(false)}
        />
      ) : null}
    </View>
  );
}

function DoneButton({
  label,
  disabled,
  onPress,
  testID,
}: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
  readonly testID?: string;
}): JSX.Element {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [
        styles.doneButton,
        {
          borderColor: theme.dividerStrong,
          backgroundColor: pressed ? theme.rowSelected : hovered ? theme.rowHover : theme.background,
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      <Ionicons aria-hidden name="checkmark" size={13} color={theme.textSecondary} />
      <Text style={[styles.doneText, { color: theme.text }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  topBar: {
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 6,
    height: TriageGeometry.threadHeaderHeight,
    paddingHorizontal: 20,
  },
  backButton: {
    alignItems: "center",
    borderRadius: Radius.sm,
    flexDirection: "row",
    gap: 2,
    marginLeft: -8,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  backLabel: {
    fontSize: 15,
    fontWeight: "500",
  },
  crumb: {
    fontSize: 13.5,
  },
  slash: {
    fontSize: 14,
    marginHorizontal: 2,
  },
  topTitle: {
    ...headerFace,
    flexShrink: 1,
    fontSize: 15,
    letterSpacing: -0.15,
  },
  scroll: {
    flex: 1,
  },
  column: {
    alignSelf: "center",
    gap: 24,
    maxWidth: 680,
    width: "100%",
  },
  columnWide: {
    paddingBottom: 40,
    paddingHorizontal: 36,
    paddingTop: 28,
  },
  columnPhone: {
    paddingBottom: 32,
    paddingHorizontal: 16,
    paddingTop: 20,
  },
  identityBlock: {
    gap: 14,
  },
  identityHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 14,
  },
  identityText: {
    flex: 1,
    gap: 2,
    minWidth: 0,
  },
  name: {
    ...headerFace,
    fontSize: 22,
    letterSpacing: -0.4,
  },
  statusLine: {
    fontSize: 13,
  },
  handles: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 16,
  },
  handleItem: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
    maxWidth: "100%",
  },
  handleText: {
    flexShrink: 1,
    fontSize: 13.5,
    fontVariant: ["tabular-nums"],
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 2,
  },
  section: {
    gap: 10,
  },
  sectionHeader: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 2,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: "600",
  },
  card: {
    borderRadius: Radius.md,
    borderWidth: 1,
    overflow: "hidden",
  },
  item: {
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 16,
  },
  itemTop: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
  },
  why: {
    flex: 1,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 21,
  },
  points: {
    gap: 6,
  },
  pointRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 8,
    paddingLeft: 2,
  },
  bullet: {
    fontSize: 14,
    lineHeight: 20,
  },
  pointText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
  },
  meta: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 2,
  },
  botChip: {
    borderRadius: Radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: Space.sm,
    paddingVertical: 2,
  },
  botText: {
    fontSize: 12,
    fontWeight: "500",
  },
  dueRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 4,
  },
  dueText: {
    fontSize: 12.5,
    fontVariant: ["tabular-nums"],
  },
  dueLate: {
    fontWeight: "600",
  },
  itemId: {
    fontSize: 12,
  },
  doneButton: {
    alignItems: "center",
    borderRadius: 7,
    borderWidth: 1,
    flexDirection: "row",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  doneText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
});
