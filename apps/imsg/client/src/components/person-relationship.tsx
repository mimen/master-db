import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";

import {
  type EventLink,
  type Priority,
  useAddTag,
  useLinkEvent,
  useRemoveTag,
  useSetFavorite,
  useSetNotes,
  useSetPriority,
  useUnlinkEvent,
} from "@/lib/identity";
import { editedLine, eventTile, PRIORITY_OPTIONS, priorityFromOption, priorityOption } from "@/lib/crm-summary";
import { showToast } from "@/lib/toast";
import { useTheme } from "@/hooks/use-theme";
import { useUnmountRef } from "@/hooks/use-unmount-ref";
import { Card, rowDivider, SectionHeader, TextAction } from "./contacts-ui";
import { CrmEventsEditor } from "./crm-events-editor";
import { useGuestLists } from "@/hooks/use-guest-lists";
import { GuestListRows, type GuestPerson } from "./guest-list-quick-add";
import { ContactsDropdown, ContactsSwitch } from "./person-controls";

export interface PersonRelationshipProps {
  readonly personId: string;
  readonly isFavorite: boolean;
  readonly priority: Priority | undefined;
  readonly tags: string[];
  readonly events: EventLink[];
  readonly notes: string | undefined;
  readonly notesUpdatedAt: string | undefined;
  /** The stored note has arrived. Until then the field is read-only, so typing can't replace a note nobody has seen. */
  readonly notesLoaded: boolean;
  readonly guest: GuestPerson;
  /** Phone: each block sits in an inset grouped card. */
  readonly grouped: boolean;
}

/** The relationship column: Favorite, Priority, Tags, Notes, Linked events and Milad's upcoming guest lists. */
export function PersonRelationship({ personId, isFavorite, priority, tags, events, notes, notesUpdatedAt, notesLoaded, guest, grouped }: PersonRelationshipProps) {
  const colors = useTheme();
  const setFavorite = useSetFavorite();
  const setPriority = useSetPriority();
  const fail = (what: string) => () => showToast(`Couldn't ${what}. Try again.`);

  const favoriteRow = (
    <View style={[styles.lr, grouped && styles.lrGrouped]}>
      <View style={styles.k}>
        {grouped ? null : <Ionicons name="star-outline" size={15} color={colors.icon} />}
        <Text style={[grouped ? styles.kGrouped : styles.kText, { color: grouped ? colors.text : colors.textSecondary }]}>Favorite</Text>
      </View>
      <ContactsSwitch
        label="Favorite"
        value={isFavorite}
        onChange={(next) => void setFavorite({ personId, is_favorite: next }).catch(fail("update the favorite"))}
      />
    </View>
  );
  const priorityRow = (
    <View style={[styles.lr, grouped && styles.lrGrouped, rowDivider(colors, false)]}>
      <View style={styles.k}>
        {grouped ? null : <Ionicons name="information-circle-outline" size={15} color={colors.icon} />}
        <Text style={[grouped ? styles.kGrouped : styles.kText, { color: grouped ? colors.text : colors.textSecondary }]}>Priority</Text>
      </View>
      <ContactsDropdown
        label="Priority"
        value={priorityOption(priority)}
        options={PRIORITY_OPTIONS}
        onChange={(value) => void setPriority({ personId, priority: priorityFromOption(value) }).catch(fail("update the priority"))}
        style={styles.priority}
      />
    </View>
  );

  return (
    <View style={styles.column}>
      <View>
        <SectionHeader title="Relationship" />
        {grouped ? (
          <Card>
            {favoriteRow}
            {priorityRow}
            <View style={[styles.tagsGrouped, rowDivider(colors, false)]}><TagChips personId={personId} tags={tags} /></View>
          </Card>
        ) : (
          <>
            {favoriteRow}
            {priorityRow}
          </>
        )}
      </View>
      {grouped ? null : (
        <View>
          <SectionHeader title="Tags" />
          <TagChips personId={personId} tags={tags} />
        </View>
      )}
      <NotesBlock personId={personId} notes={notes} updatedAt={notesUpdatedAt} loaded={notesLoaded} />
      <LinkedEvents personId={personId} events={events} grouped={grouped} />
      <GuestLists person={guest} grouped={grouped} />
    </View>
  );
}

function GuestLists({ person, grouped }: { readonly person: GuestPerson; readonly grouped: boolean }) {
  const { events, update } = useGuestLists();
  if (!events?.length) return null;
  const rows = <GuestListRows person={person} events={events} onAdded={update} />;
  return (
    <View>
      <SectionHeader title="Guest list" />
      {grouped ? <Card style={styles.guestCard}>{rows}</Card> : rows}
    </View>
  );
}

function TagChips({ personId, tags }: { readonly personId: string; readonly tags: string[] }) {
  const colors = useTheme();
  const addTag = useAddTag();
  const removeTag = useRemoveTag();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const submittedRef = useRef(false);
  const submit = () => {
    if (submittedRef.current) return;
    submittedRef.current = true;
    const tag = draft.trim();
    setAdding(false);
    setDraft("");
    if (tag) void addTag({ personId, tag }).catch(() => showToast("Couldn't add the tag. Try again."));
  };
  return (
    <View style={styles.tags}>
      {tags.map((tag) => (
        <Pressable
          key={tag}
          accessibilityRole="button"
          accessibilityLabel={`Remove tag ${tag}`}
          onPress={() => void removeTag({ personId, tag }).catch(() => showToast("Couldn't remove the tag. Try again."))}
          style={({ hovered }: { hovered?: boolean }) => [styles.tag, { backgroundColor: hovered ? colors.rowSelected : colors.field }]}
        >
          {({ hovered }: { hovered?: boolean }) => (
            <>
              <Text style={[styles.tagText, { color: colors.textSecondary }]}>{tag ? tag[0].toUpperCase() + tag.slice(1) : ""}</Text>
              {hovered ? <Ionicons name="close" size={11} color={colors.textSecondary} /> : null}
            </>
          )}
        </Pressable>
      ))}
      {adding ? (
        <TextInput
          autoFocus
          accessibilityLabel="New tag"
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={submit}
          onBlur={submit}
          placeholder="Tag"
          placeholderTextColor={colors.textTertiary}
          style={[styles.tag, styles.tagInput, { borderColor: colors.focusRing, color: colors.text }]}
        />
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add tag"
          onPress={() => {
            submittedRef.current = false;
            setAdding(true);
          }}
          style={({ hovered }: { hovered?: boolean }) => [styles.tag, styles.tagAdd, { borderColor: colors.dividerStrong }, hovered && { backgroundColor: colors.rowHover }]}
        >
          <Ionicons name="add" size={13} color={colors.textSecondary} />
          <Text style={[styles.tagText, { color: colors.textSecondary }]}>Tag</Text>
        </Pressable>
      )}
    </View>
  );
}

function NotesBlock({ personId, notes, updatedAt, loaded }: { readonly personId: string; readonly notes: string | undefined; readonly updatedAt: string | undefined; readonly loaded: boolean }) {
  const colors = useTheme();
  const setNotes = useSetNotes();
  const [draft, setDraft] = useState(notes ?? "");
  const [prevNotes, setPrevNotes] = useState(notes);
  if (notes !== prevNotes) {
    setPrevNotes(notes);
    setDraft(notes ?? "");
  }
  const save = () => {
    if (draft.trim() === (notes ?? "").trim()) return;
    void setNotes({ personId, notes: draft }).catch(() => showToast("Couldn't save the notes. Try again."));
  };
  // Closing the card takes the field away without a blur.
  const saveOnClose = useUnmountRef(save);
  return (
    <View ref={saveOnClose}>
      <SectionHeader title="Notes" />
      <Card style={styles.notes}>
        <TextInput
          accessibilityLabel="Notes"
          editable={loaded}
          multiline
          value={draft}
          onChangeText={setDraft}
          onBlur={save}
          placeholder="Add a note"
          placeholderTextColor={colors.textTertiary}
          style={[styles.notesInput, { color: colors.text }, { outlineStyle: "none" } as object]}
        />
        {updatedAt && notes ? <Text style={[styles.edited, { color: colors.textTertiary }]}>{editedLine(updatedAt)}</Text> : null}
      </Card>
    </View>
  );
}

function LinkedEvents({ personId, events, grouped }: { readonly personId: string; readonly events: EventLink[]; readonly grouped: boolean }) {
  const colors = useTheme();
  const linkEvent = useLinkEvent();
  const unlinkEvent = useUnlinkEvent();
  const [linking, setLinking] = useState(false);
  const rows = events.map((e, i) => {
    const tile = eventTile(e.start_date);
    return (
      <Pressable
        key={e.linkId}
        accessibilityRole="button"
        accessibilityLabel={`${e.name}${tile ? `, ${tile.long}` : ""}. Unlink`}
        onLongPress={() => void unlinkEvent({ linkId: e.linkId }).catch(() => showToast("Couldn't unlink the event. Try again."))}
        style={[grouped ? styles.evGrouped : styles.ev, rowDivider(colors, i === 0)]}
      >
        {grouped ? (
          <>
            {tile ? <Text style={[styles.evWhen, { color: colors.textSecondary }]}>{tile.long}</Text> : null}
            <Text style={[styles.evNameGrouped, { color: colors.text }]}>{e.name}</Text>
          </>
        ) : (
          <>
            <View style={[styles.tile, { borderColor: colors.dividerStrong }]}>
              <Text style={[styles.tileDay, { color: colors.text }]}>{tile?.day ?? "–"}</Text>
              <Text style={[styles.tileMonth, { color: colors.textSecondary }]}>{tile?.month ?? ""}</Text>
            </View>
            <View style={styles.evText}>
              <Text numberOfLines={1} style={[styles.evName, { color: colors.text }]}>{e.name}</Text>
              {tile?.time ? <Text style={[styles.evTime, { color: colors.textSecondary }]}>{tile.time}</Text> : null}
            </View>
          </>
        )}
      </Pressable>
    );
  });
  return (
    <View>
      <SectionHeader title="Linked events" trailing={<TextAction label={linking ? "Done" : "Link event"} onPress={() => setLinking((v) => !v)} />} />
      {grouped && rows.length > 0 ? <Card>{rows}</Card> : rows}
      {linking ? (
        <View style={styles.linker}>
          <CrmEventsEditor
            events={events}
            hideChips
            onLink={async (record) => {
              await linkEvent({ personId, airtable_event_id: record.record_id, event_name: record.name, start_date: record.start_date });
              setLinking(false);
            }}
            onUnlink={() => undefined}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  column: { gap: 22 },
  lr: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", minHeight: 44 },
  lrGrouped: { minHeight: 52, paddingHorizontal: 14 },
  k: { alignItems: "center", flexDirection: "row", gap: 8 },
  kText: { fontSize: 12.5 },
  kGrouped: { fontSize: 16 },
  priority: { minWidth: 150 },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  tagsGrouped: { paddingHorizontal: 14, paddingVertical: 12 },
  tag: { alignItems: "center", borderRadius: 999, flexDirection: "row", gap: 4, height: 26, paddingHorizontal: 11 },
  tagText: { fontSize: 12.5, fontWeight: "500" },
  tagAdd: { backgroundColor: "transparent", borderWidth: 1 },
  tagInput: { borderWidth: 1.5, fontSize: 12.5, minWidth: 80, paddingVertical: 0 },
  notes: { paddingHorizontal: 12, paddingVertical: 10 },
  notesInput: { fontSize: 13, lineHeight: 19, minHeight: 40, padding: 0 },
  edited: { fontSize: 11.5, marginTop: 6 },
  ev: { alignItems: "center", flexDirection: "row", gap: 12, paddingVertical: 8 },
  evGrouped: { paddingHorizontal: 14, paddingVertical: 10 },
  evWhen: { fontSize: 13 },
  evNameGrouped: { fontSize: 16, marginTop: 2 },
  tile: { alignItems: "center", borderRadius: 8, borderWidth: 1, paddingVertical: 4, width: 44 },
  tileDay: { fontSize: 15, fontVariant: ["tabular-nums"], fontWeight: "600", lineHeight: 17 },
  tileMonth: { fontSize: 10.5 },
  evText: { flex: 1, minWidth: 0 },
  evName: { fontSize: 12.5, fontWeight: "600" },
  evTime: { fontSize: 12, marginTop: 2 },
  linker: { marginTop: 8 },
  guestCard: { paddingHorizontal: 14, paddingVertical: 2 },
});
