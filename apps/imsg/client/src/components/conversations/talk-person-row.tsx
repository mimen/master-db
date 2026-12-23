import { memo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { PersonAvatar } from "@/components/avatar";
import { TriageGeometry } from "@/constants/triage-theme";
import { useLayoutMode } from "@/hooks/use-layout-mode";
import { useTheme } from "@/hooks/use-theme";
import { talkDue, talkLine, talkWhen, type OpenTalkPerson } from "@/lib/inbox-model";
import { talkPersonSubtitle } from "./talk-person-format";

function TalkPersonRowInner({
  person,
  selected,
  onOpen,
}: {
  readonly person: OpenTalkPerson;
  readonly selected: boolean;
  readonly onOpen?: (person: OpenTalkPerson) => void;
}) {
  const theme = useTheme();
  const { wide: compact } = useLayoutMode();
  const [hovered, setHovered] = useState(false);
  const late = person.due !== undefined && talkWhen(person.due, Date.now()) === "Overdue";
  const subtitle = talkPersonSubtitle(person);
  const summary = talkLine(person);
  const fill = selected ? theme.rowSelected : hovered ? theme.rowHover : "transparent";

  return (
    <View style={styles.gap}>
      <Pressable
        testID="talk-person-row"
        role="button"
        aria-selected={selected}
        aria-label={[
          person.displayName,
          summary,
          person.due ? `${late ? "overdue since" : "due"} ${talkDue(person.due)}` : null,
          subtitle,
        ].filter(Boolean).join(", ")}
        onPress={() => onOpen?.(person)}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={({ pressed }) => [
          styles.row,
          compact ? styles.rowWide : styles.rowPhone,
          { backgroundColor: pressed && !selected ? theme.rowSelected : fill },
        ]}
      >
        <PersonAvatar
          address={person.phone ?? person.email ?? null}
          name={person.displayName}
          size={compact ? 32 : 44}
          photoUrl={null}
        />
        <View style={styles.content}>
          <View style={styles.topLine}>
            <Text numberOfLines={1} style={[styles.name, { color: theme.text, fontSize: compact ? 13 : 17 }]}>
              {person.displayName}
            </Text>
            {person.due ? (
              <Text style={[styles.time, { color: late ? theme.destructive : theme.textTertiary, fontSize: compact ? 12 : 15 }, late && styles.late]}>
                {talkDue(person.due)}
              </Text>
            ) : null}
          </View>
          <Text
            numberOfLines={2}
            style={[styles.preview, { color: theme.textSecondary, fontSize: compact ? 12.5 : 15, lineHeight: compact ? 17 : 20 }]}
          >
            {summary}
          </Text>
          <Text
            numberOfLines={1}
            style={[styles.subtitle, { color: theme.textTertiary, fontSize: compact ? 11.5 : 13, lineHeight: compact ? 15 : 18 }]}
          >
            {subtitle}
          </Text>
        </View>
      </Pressable>
    </View>
  );
}

export const TalkPersonRow = memo(TalkPersonRowInner);

const styles = StyleSheet.create({
  gap: { marginBottom: TriageGeometry.rowGap },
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
  name: {
    flex: 1,
    fontWeight: "600",
    minWidth: 0,
  },
  time: {
    flexShrink: 0,
    fontVariant: ["tabular-nums"],
  },
  late: {
    fontWeight: "600",
  },
  preview: {
    marginTop: 1,
  },
  subtitle: {
    marginTop: 2,
  },
});
