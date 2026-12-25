import { useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import type { AirtableEventRow, EventLink } from "@/lib/identity";
import { useSearchEvents } from "@/lib/identity";
import { useTheme } from "@/hooks/use-theme";
import { useUnmountRef } from "@/hooks/use-unmount-ref";
import { HOVER_DIM, Radii, Type } from "@/constants/theme";
import { showToast } from "@/lib/toast";

export interface CrmEventsEditorProps {
  events: EventLink[];
  hideChips?: boolean;
  onLink: (record: AirtableEventRow) => Promise<void>;
  onUnlink: (linkId: string) => void;
}

/**
 * Shared event/project-association editor — linked-event chips (with
 * unlink) plus a debounced Airtable Events search-to-add row. Reused by
 * PersonCrmSection and ChatCrmSection (person and GROUP chat both support
 * event links, same UI either way — see convex/schema/identity/event_links.ts).
 * Owner-agnostic: the caller's onLink/onUnlink close over personId/conversationId.
 */
export function CrmEventsEditor({ events, hideChips = false, onLink, onUnlink }: CrmEventsEditorProps) {
  const theme = useTheme();
  const searchEvents = useSearchEvents();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<AirtableEventRow[]>([]);
  const [searching, setSearching] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const seqRef = useRef(0);

  const cancelPending = () => {
    clearTimeout(timerRef.current);
    seqRef.current += 1;
  };
  const attachWrap = useUnmountRef(cancelPending);

  const runSearch = (text: string) => {
    setQuery(text);
    cancelPending();
    const needle = text.trim();
    if (needle.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }
    const seq = seqRef.current;
    setSearching(true);
    timerRef.current = setTimeout(async () => {
      try {
        const found = await searchEvents({ query: needle });
        if (seq === seqRef.current) setResults(found);
      } catch {
        if (seq === seqRef.current) showToast("Couldn't search events. Try again.");
      } finally {
        if (seq === seqRef.current) setSearching(false);
      }
    }, 150);
  };

  const link = (record: AirtableEventRow) => {
    cancelPending();
    setQuery("");
    setResults([]);
    setSearching(false);
    void onLink(record).catch(() => showToast("Couldn't link the event. Try again."));
  };

  const alreadyLinked = new Set(events.map((e) => e.id));

  return (
    <View ref={attachWrap} style={styles.wrap}>
      {!hideChips && events.length > 0 && (
        <View style={styles.chipRow}>
          {events.map((e) => (
            <View key={e.linkId} style={[styles.chip, { backgroundColor: theme.backgroundElement }]}>
              <Ionicons name="calendar-outline" size={12} color={theme.textSecondary} />
              <Text style={[styles.chipLabel, { color: theme.text }]}>{e.name}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Unlink ${e.name}`}
                hitSlop={6}
                onPress={() => onUnlink(e.linkId)}
              >
                {({ hovered, pressed }) => <Ionicons name="close" size={12} color={hovered || pressed ? theme.text : theme.textSecondary} />}
              </Pressable>
            </View>
          ))}
        </View>
      )}
      <View style={[styles.searchWrap, { backgroundColor: theme.backgroundElement }]}>
        <Ionicons name="search" size={13} color={theme.textSecondary} />
        <TextInput
          value={query}
          onChangeText={runSearch}
          placeholder="Link an event…"
          placeholderTextColor={theme.textSecondary}
          style={[styles.searchInput, { color: theme.text }]}
        />
        {searching && <ActivityIndicator size="small" />}
      </View>
      {results.length > 0 && (
        <View style={[styles.results, { backgroundColor: theme.backgroundElement }]}>
          {results
            .filter((r) => !alreadyLinked.has(r.record_id))
            .map((r) => (
              <Pressable
                key={r.record_id}
                accessibilityRole="button"
                accessibilityLabel={`Link event ${r.name}`}
                onPress={() => link(r)}
                style={({ hovered, pressed }) => [styles.resultRow, hovered && !pressed && { backgroundColor: theme.backgroundSelected }, pressed && { backgroundColor: theme.backgroundSelected, opacity: HOVER_DIM }]}
              >
                <Text style={{ color: theme.text, fontSize: Type.secondary }} numberOfLines={1}>
                  {r.name}
                </Text>
                <Ionicons name="add-circle-outline" size={16} color={theme.accent} />
              </Pressable>
            ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  chipRow: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    alignItems: "center",
    borderRadius: Radii.chip,
    flexDirection: "row",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  chipLabel: { fontSize: Type.secondary },
  searchWrap: {
    alignItems: "center",
    borderRadius: Radii.chip,
    flexDirection: "row",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  searchInput: { flex: 1, fontSize: Type.secondary, paddingVertical: 2 },
  results: { borderRadius: Radii.input, overflow: "hidden" },
  resultRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
});
