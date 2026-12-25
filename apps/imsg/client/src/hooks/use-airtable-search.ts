import { useCallback, useMemo, useRef, useState } from "react";

import {
  type AirtableHumanRow,
  type ContactListRow,
  useAddPersonFromAirtable,
  useListPeople,
  useSearchAirtableHumans,
} from "@/lib/identity";
import { showToast } from "@/lib/toast";

export interface UseAirtableSearchResult {
  /** Airtable Humans matching the query that AREN'T already one of your contacts. */
  results: AirtableHumanRow[];
  /** Your existing contacts — callers that also list local contacts alongside Airtable results reuse this instead of a second useListPeople(). */
  people: ContactListRow[] | undefined;
  /** Links the person into the identity graph, removes them from `results`, then calls onAdded. */
  add: (human: AirtableHumanRow) => Promise<void>;
  /** The record_id currently being added, for a per-row spinner. */
  addingId: string | null;
  /** Drives the debounced remote Airtable search directly from query input handlers. */
  search: (needle: string) => void;
  /** Cancels any pending remote Airtable search (call on unmount). */
  cancel: () => void;
}

/**
 * Debounced Airtable Humans search, filtered to exclude people you already
 * have (by airtable_human_id), plus the add-and-link flow. Shared by the
 * Contacts screen and the New Message screen — both search "existing
 * contacts first, unlinked Airtable matches below," and both need the same
 * add/dedupe/evict behavior when you tap a result.
 */
export function useAirtableSearch(onAdded: (personId: string, human: AirtableHumanRow) => void): UseAirtableSearchResult {
  const people = useListPeople();
  // Raw Airtable matches, unfiltered — the already-linked exclusion is
  // computed at render time (below), so an unrelated people-table change
  // never re-fires the remote Airtable search.
  const [rawResults, setRawResults] = useState<AirtableHumanRow[]>([]);
  const [addingId, setAddingId] = useState<string | null>(null);
  const searchAirtable = useSearchAirtableHumans();
  const addFromAirtable = useAddPersonFromAirtable();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);
  const lastNeedleRef = useRef("");

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    seqRef.current += 1;
  }, []);

  const search = useCallback((needle: string) => {
    if (needle === lastNeedleRef.current) return;
    lastNeedleRef.current = needle;
    cancel();
    if (needle.length < 2) {
      setRawResults([]);
      return;
    }
    const seq = seqRef.current;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      searchAirtable({ query: needle })
        .then((found) => {
          if (seq === seqRef.current) setRawResults(found);
        })
        .catch(() => {
          if (seq === seqRef.current) setRawResults([]);
        });
    }, 250);
  }, [cancel, searchAirtable]);

  const results = useMemo(() => {
    const alreadyLinked = new Set((people ?? []).map((p) => p.airtable_human_id).filter(Boolean));
    return rawResults.filter((r) => !alreadyLinked.has(r.record_id));
  }, [rawResults, people]);

  const addingRef = useRef<string | null>(null);
  const add = async (human: AirtableHumanRow) => {
    if (addingRef.current !== null) return;
    addingRef.current = human.record_id;
    setAddingId(human.record_id);
    try {
      const result = await addFromAirtable({
        record_id: human.record_id,
        display_name: human.display_name,
        first_name: human.first_name,
        last_name: human.last_name,
        phone: human.phone,
        email: human.email,
        phones: human.phones,
        emails: human.emails,
      });
      // Local eviction ahead of `people` catching up via Convex reactivity.
      setRawResults((current) => current.filter((r) => r.record_id !== human.record_id));
      onAdded(result.personId, human);
    } catch {
      showToast("Couldn't add the contact. Try again.");
    } finally {
      addingRef.current = null;
      setAddingId(null);
    }
  };

  return { results, people, add, addingId, search, cancel };
}
