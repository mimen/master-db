import type { OptimisticLocalStore, OptimisticUpdate } from "convex/browser";
import { optimisticallyUpdateValueInPaginatedQuery } from "convex/react";
import { makeFunctionReference, type FunctionReturnType } from "convex/server";
import { matchesAnyAddress } from "@shared/address";
import type { ConversationId } from "@shared/types";

import { commaApi } from "./convex-api";
import type { ChatCrm, ContactListRow, EventLink, IdentityRow, Priority, WhoIsResult } from "./identity";

/**
 * Optimistic updaters for all identity and CRM Convex mutations (`whoIs`, `listPeople`,
 * `listTags`, `chatCrm`, and conversation directory CRM/name fields). Kept in its own
 * side-effect-free module so Metro tree-shakes it out of the first-visit bundle; only
 * lazy Contact/Details chunks import the mutation hooks that use it.
 */

const whoIsRef = () => makeFunctionReference<"query", { handle: string }, WhoIsResult>("identity/queries:whoIs");
const listPeopleRef = () => makeFunctionReference<"query", Record<string, never>, ContactListRow[]>("identity/queries:listPeople");
const listTagsRef = () => makeFunctionReference<"query", Record<string, never>, Array<{ tag: string; count: number }>>("identity/queries:listTags");
const chatCrmRef = () => makeFunctionReference<"query", { conversationIds?: ConversationId[] }, Record<string, ChatCrm>>("identity/queries:chatCrm");

type ConversationRow = FunctionReturnType<typeof commaApi.listConversations>["page"][number];

function clampPriority(n: number): number {
  return Math.min(5, Math.max(1, Math.round(n)));
}

function normalizeHandle(handle: string): string {
  const trimmed = handle.trim();
  if (trimmed.includes("@")) return trimmed.toLowerCase();
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  return digits.length > 0 ? `+${digits}` : trimmed;
}

function sortPeople(rows: ContactListRow[]): ContactListRow[] {
  return [...rows].sort((a, b) => a.display_name.localeCompare(b.display_name));
}

function adjustTagCount(store: OptimisticLocalStore, tag: string, delta: 1 | -1): void {
  const ref = listTagsRef();
  const list = store.getQuery(ref, {});
  if (!list) return;
  const existing = list.find((entry) => entry.tag === tag);
  if (delta === 1) {
    const next = existing
      ? list.map((entry) => (entry.tag === tag ? { ...entry, count: entry.count + 1 } : entry))
      : [...list, { tag, count: 1 }];
    store.setQuery(ref, {}, next);
  } else if (existing) {
    const next = existing.count <= 1
      ? list.filter((entry) => entry.tag !== tag)
      : list.map((entry) => (entry.tag === tag ? { ...entry, count: entry.count - 1 } : entry));
    store.setQuery(ref, {}, next);
  }
}

/** Collects every known phone/email handle for a person from cached queries so matching DMs can patch too. */
function handlesForPerson(store: OptimisticLocalStore, personId: string): string[] {
  const handles = new Set<string>();
  const people = store.getQuery(listPeopleRef(), {});
  const listed = people?.find((row) => row._id === personId);
  if (listed) {
    for (const phone of listed.normalized_phones) handles.add(phone);
    for (const email of listed.normalized_emails) handles.add(email);
  }
  for (const { value } of store.getAllQueries(whoIsRef())) {
    if (value?.found && value.person._id === personId) {
      for (const phone of value.person.normalized_phones) handles.add(phone);
      for (const email of value.person.normalized_emails) handles.add(email);
    }
  }
  return [...handles];
}

function patchWhoIsByPerson(
  store: OptimisticLocalStore,
  personId: string,
  update: (current: Extract<WhoIsResult, { found: true }>) => Extract<WhoIsResult, { found: true }>,
): void {
  const ref = whoIsRef();
  for (const { args, value } of store.getAllQueries(ref)) {
    if (value?.found && value.person._id === personId) {
      store.setQuery(ref, args, update(value));
    }
  }
}

function patchListedPerson(
  store: OptimisticLocalStore,
  personId: string,
  update: (row: ContactListRow) => ContactListRow,
  resort = false,
): void {
  const ref = listPeopleRef();
  const people = store.getQuery(ref, {});
  if (!people) return;
  let changed = false;
  const next = people.map((row) => {
    if (row._id !== personId) return row;
    changed = true;
    return update(row);
  });
  if (changed) store.setQuery(ref, {}, resort ? sortPeople(next) : next);
}

function patchDmConversations(
  store: OptimisticLocalStore,
  personId: string,
  update: (row: ConversationRow) => ConversationRow,
): void {
  const handles = handlesForPerson(store, personId);
  if (handles.length === 0) return;
  optimisticallyUpdateValueInPaginatedQuery(store, commaApi.listConversations, {}, (row) => {
    if (row.isGroup || row.participants.length !== 1) return row;
    const address = row.participants[0]?.address;
    return address && matchesAnyAddress(address, handles) ? update(row) : row;
  });
}

function patchConversationCrm(
  store: OptimisticLocalStore,
  conversationId: ConversationId,
  updateCrm: (crm: ChatCrm) => ChatCrm,
): void {
  const ref = chatCrmRef();
  for (const { args, value } of store.getAllQueries(ref)) {
    if (!value) continue;
    const ids = args.conversationIds;
    if (ids && !ids.includes(conversationId)) continue;
    const current = value[conversationId] ?? { tags: [], events: [] };
    store.setQuery(ref, args, { ...value, [conversationId]: updateCrm(current) });
  }
  optimisticallyUpdateValueInPaginatedQuery(store, commaApi.listConversations, {}, (row) => {
    if (row._id !== conversationId) return row;
    const next = updateCrm({
      is_favorite: row.crm?.is_favorite,
      priority: row.crm?.priority,
      tags: row.crm?.tags ?? [],
      events: [],
    });
    const crm = {
      ...(next.is_favorite !== undefined ? { is_favorite: next.is_favorite } : {}),
      ...(next.priority !== undefined ? { priority: next.priority } : {}),
      tags: next.tags,
    };
    return { ...row, crm };
  });
}

/** Synthesizes an immediate WhoIsResult from a cached ContactListRow while live whoIs loads. */
export function fallbackWhoIsFromContact(address: string, contact: ContactListRow | null | undefined): WhoIsResult | undefined {
  if (!contact) return undefined;
  const identities: IdentityRow[] = [
    ...contact.normalized_phones.map((value): IdentityRow => ({
      kind: "phone",
      source: "apple_contact",
      value,
      normalized: value,
      chat_count: 0,
    })),
    ...contact.normalized_emails.map((value): IdentityRow => ({
      kind: "email",
      source: "apple_contact",
      value,
      normalized: value,
      chat_count: 0,
    })),
  ];
  return {
    found: true,
    normalized: address,
    person: {
      _id: contact._id,
      display_name: contact.display_name,
      first_name: contact.first_name,
      last_name: contact.last_name,
      nickname: contact.nickname,
      organization: contact.organization,
      is_favorite: contact.is_favorite,
      priority: contact.priority,
      normalized_phones: contact.normalized_phones,
      normalized_emails: contact.normalized_emails,
      identity_count: identities.length,
      message_count: contact.message_count ?? 0,
      is_self: false,
      airtable_human_id: contact.airtable_human_id,
      primary_handle: contact.primary_handle,
      created_at: contact.created_at,
    },
    tags: contact.tags ?? [],
    events: contact.events ?? [],
    identities,
  };
}

export const identityOptimistic = {
  renamePerson: ((store, { personId, display_name, first_name, last_name, nickname, organization }) => {
    const clean = (value: string | undefined): string | undefined => (value === undefined ? undefined : value.trim() || undefined);
    const computeName = (prev: { display_name?: string; first_name?: string; last_name?: string }) => {
      const nextFirst = first_name !== undefined ? clean(first_name) : prev.first_name;
      const nextLast = last_name !== undefined ? clean(last_name) : prev.last_name;
      const rederive = display_name !== undefined || first_name !== undefined || last_name !== undefined;
      const nextDisplay = rederive
        ? clean(display_name) || [nextFirst, nextLast].filter(Boolean).join(" ") || prev.display_name || ""
        : prev.display_name || "";
      return { nextFirst, nextLast, nextDisplay };
    };
    let resolvedDisplay: string | undefined;
    patchWhoIsByPerson(store, personId, (cur) => {
      const { nextFirst, nextLast, nextDisplay } = computeName(cur.person);
      resolvedDisplay = nextDisplay || cur.person.display_name;
      return {
        ...cur,
        person: {
          ...cur.person,
          display_name: resolvedDisplay,
          first_name: nextFirst,
          last_name: nextLast,
          ...(nickname !== undefined ? { nickname: clean(nickname) } : {}),
          ...(organization !== undefined ? { organization: clean(organization) } : {}),
        },
      };
    });
    patchListedPerson(store, personId, (row) => {
      const { nextFirst, nextLast, nextDisplay } = computeName(row);
      resolvedDisplay = nextDisplay || row.display_name;
      return {
        ...row,
        display_name: resolvedDisplay,
        first_name: nextFirst,
        last_name: nextLast,
        ...(nickname !== undefined ? { nickname: clean(nickname) } : {}),
        ...(organization !== undefined ? { organization: clean(organization) } : {}),
      };
    }, true);
    if (resolvedDisplay) {
      const nextName = resolvedDisplay;
      patchDmConversations(store, personId, (row) => ({
        ...row,
        displayName: nextName,
        participants: row.participants.map((participant) => ({ ...participant, name: nextName })),
      }));
    }
  }) satisfies OptimisticUpdate<{
    personId: string;
    display_name?: string;
    first_name?: string;
    last_name?: string;
    nickname?: string;
    organization?: string;
  }>,

  setFavorite: ((store, { personId, is_favorite }) => {
    patchWhoIsByPerson(store, personId, (cur) => ({ ...cur, person: { ...cur.person, is_favorite } }));
    patchListedPerson(store, personId, (row) => ({ ...row, is_favorite }));
    patchDmConversations(store, personId, (row) => ({
      ...row,
      crm: { ...(row.crm ?? { tags: [] }), is_favorite },
    }));
  }) satisfies OptimisticUpdate<{ personId: string; is_favorite: boolean }>,

  setPriority: ((store, { personId, priority }) => {
    const next = priority == null ? undefined : clampPriority(priority);
    patchWhoIsByPerson(store, personId, (cur) => ({ ...cur, person: { ...cur.person, priority: next } }));
    patchListedPerson(store, personId, (row) => ({ ...row, priority: next }));
    patchDmConversations(store, personId, (row) => {
      const base = { ...(row.crm ?? { tags: [] }) };
      if (next === undefined) delete base.priority;
      else base.priority = next;
      return { ...row, crm: base };
    });
  }) satisfies OptimisticUpdate<{ personId: string; priority?: Priority | null }>,

  addTag: ((store, { personId, tag }) => {
    const normalized = tag.trim().toLowerCase();
    if (!normalized) return;
    let added = false;
    patchWhoIsByPerson(store, personId, (cur) => {
      if (cur.tags.includes(normalized)) return cur;
      added = true;
      return { ...cur, tags: [...cur.tags, normalized].sort() };
    });
    patchListedPerson(store, personId, (row) => {
      const current = row.tags ?? [];
      if (current.includes(normalized)) return row;
      added = true;
      return { ...row, tags: [...current, normalized].sort() };
    });
    patchDmConversations(store, personId, (row) => {
      const current = row.crm?.tags ?? [];
      if (current.includes(normalized)) return row;
      return { ...row, crm: { ...(row.crm ?? { tags: [] }), tags: [...current, normalized].sort() } };
    });
    if (added) adjustTagCount(store, normalized, 1);
  }) satisfies OptimisticUpdate<{ personId: string; tag: string }>,

  removeTag: ((store, { personId, tag }) => {
    const normalized = tag.trim().toLowerCase();
    let removed = false;
    patchWhoIsByPerson(store, personId, (cur) => {
      if (!cur.tags.includes(normalized)) return cur;
      removed = true;
      return { ...cur, tags: cur.tags.filter((t) => t !== normalized) };
    });
    patchListedPerson(store, personId, (row) => {
      const current = row.tags ?? [];
      if (!current.includes(normalized)) return row;
      removed = true;
      return { ...row, tags: current.filter((t) => t !== normalized) };
    });
    patchDmConversations(store, personId, (row) => {
      const current = row.crm?.tags ?? [];
      if (!current.includes(normalized)) return row;
      return { ...row, crm: { ...(row.crm ?? { tags: [] }), tags: current.filter((t) => t !== normalized) } };
    });
    if (removed) adjustTagCount(store, normalized, -1);
  }) satisfies OptimisticUpdate<{ personId: string; tag: string }>,

  setNotes: ((store, { personId, notes }) => {
    const next = notes.trim() || undefined;
    const now = next ? new Date().toISOString() : undefined;
    patchWhoIsByPerson(store, personId, (cur) => ({
      ...cur,
      person: { ...cur.person, notes: next, notes_updated_at: now },
    }));
  }) satisfies OptimisticUpdate<{ personId: string; notes: string }>,

  setPrimaryHandle: ((store, { personId, handle }) => {
    patchWhoIsByPerson(store, personId, (cur) => ({ ...cur, person: { ...cur.person, primary_handle: handle } }));
    patchListedPerson(store, personId, (row) => ({ ...row, primary_handle: handle }));
  }) satisfies OptimisticUpdate<{ personId: string; handle: string }>,

  addHandle: ((store, { personId, handle }) => {
    const normalized = normalizeHandle(handle);
    const isEmail = normalized.includes("@");
    const newIdentity: IdentityRow = {
      kind: isEmail ? "email" : "phone",
      source: "manual",
      value: handle.trim(),
      normalized,
      chat_count: 0,
    };
    let updatedWho: Extract<WhoIsResult, { found: true }> | null = null;
    patchWhoIsByPerson(store, personId, (cur) => {
      const phones = !isEmail && !cur.person.normalized_phones.includes(normalized)
        ? [...cur.person.normalized_phones, normalized]
        : cur.person.normalized_phones;
      const emails = isEmail && !cur.person.normalized_emails.includes(normalized)
        ? [...cur.person.normalized_emails, normalized]
        : cur.person.normalized_emails;
      const identities = cur.identities.some((id) => id.normalized === normalized)
        ? cur.identities
        : [...cur.identities, newIdentity];
      updatedWho = {
        ...cur,
        person: { ...cur.person, normalized_phones: phones, normalized_emails: emails, identity_count: identities.length },
        identities,
      };
      return updatedWho;
    });
    patchListedPerson(store, personId, (row) => ({
      ...row,
      normalized_phones: !isEmail && !row.normalized_phones.includes(normalized)
        ? [...row.normalized_phones, normalized]
        : row.normalized_phones,
      normalized_emails: isEmail && !row.normalized_emails.includes(normalized)
        ? [...row.normalized_emails, normalized]
        : row.normalized_emails,
    }));
    const listed = store.getQuery(listPeopleRef(), {})?.find((row) => row._id === personId);
    const whoRef = whoIsRef();
    for (const { args, value } of store.getAllQueries(whoRef)) {
      if (value && !value.found && matchesAnyAddress(args.handle, [handle, normalized])) {
        const synthesized = updatedWho ?? fallbackWhoIsFromContact(args.handle, listed);
        if (synthesized) store.setQuery(whoRef, args, synthesized);
      }
    }
  }) satisfies OptimisticUpdate<{ personId: string; handle: string }>,

  createPerson: ((store, args) => {
    const normalized = normalizeHandle(args.handle);
    const isEmail = normalized.includes("@");
    const first = args.first_name?.trim() || undefined;
    const last = args.last_name?.trim() || undefined;
    const nickname = args.nickname?.trim() || undefined;
    const organization = args.organization?.trim() || undefined;
    const displayName = args.display_name?.trim() || [first, last].filter(Boolean).join(" ") || normalized;
    const tempId = `optimistic-person-${normalized}`;
    const newRow: ContactListRow = {
      _id: tempId,
      display_name: displayName,
      first_name: first,
      last_name: last,
      nickname,
      organization,
      normalized_phones: isEmail ? [] : [normalized],
      normalized_emails: isEmail ? [normalized] : [],
      message_count: 0,
      tags: [],
      events: [],
    };
    const peopleRef = listPeopleRef();
    const people = store.getQuery(peopleRef, {});
    if (people && !people.some((row) => matchesAnyAddress(normalized, [...row.normalized_phones, ...row.normalized_emails]))) {
      store.setQuery(peopleRef, {}, sortPeople([...people, newRow]));
    }
    const synthesized = fallbackWhoIsFromContact(args.handle, newRow)!;
    const whoRef = whoIsRef();
    for (const { args: qArgs, value } of store.getAllQueries(whoRef)) {
      if (value && !value.found && matchesAnyAddress(qArgs.handle, [args.handle, normalized])) {
        store.setQuery(whoRef, qArgs, synthesized);
      }
    }
  }) satisfies OptimisticUpdate<{
    handle: string;
    display_name?: string;
    first_name?: string;
    last_name?: string;
    nickname?: string;
    organization?: string;
  }>,

  mergePeople: ((store, { keepId, mergeId }) => {
    const peopleRef = listPeopleRef();
    const people = store.getQuery(peopleRef, {});
    const gone = people?.find((row) => row._id === mergeId);
    if (people && gone) {
      const next = people.flatMap((row) => {
        if (row._id === mergeId) return [];
        if (row._id !== keepId) return [row];
        return [{
          ...row,
          normalized_phones: [...new Set([...row.normalized_phones, ...gone.normalized_phones])],
          normalized_emails: [...new Set([...row.normalized_emails, ...gone.normalized_emails])],
          tags: [...new Set([...(row.tags ?? []), ...(gone.tags ?? [])])].sort(),
          events: [...(row.events ?? []), ...(gone.events ?? []).filter((ev) => !(row.events ?? []).some((e) => e.id === ev.id))],
          message_count: (row.message_count ?? 0) + (gone.message_count ?? 0),
          organization: row.organization ?? gone.organization,
        }];
      });
      store.setQuery(peopleRef, {}, next);
    }
    const mergedRow = store.getQuery(peopleRef, {})?.find((row) => row._id === keepId);
    if (mergedRow) {
      const whoRef = whoIsRef();
      for (const { args, value } of store.getAllQueries(whoRef)) {
        if (value?.found && (value.person._id === keepId || value.person._id === mergeId)) {
          const next = fallbackWhoIsFromContact(args.handle, mergedRow);
          if (next) store.setQuery(whoRef, args, next);
        }
      }
    }
  }) satisfies OptimisticUpdate<{ keepId: string; mergeId: string }>,

  markNotDuplicate: ((store, { personId, otherId }) => {
    const peopleRef = listPeopleRef();
    const people = store.getQuery(peopleRef, {});
    if (!people) return;
    const addPair = (row: ContactListRow, targetId: string): ContactListRow => {
      const existing = row.not_duplicate_of ?? [];
      return existing.includes(targetId) ? row : { ...row, not_duplicate_of: [...existing, targetId] };
    };
    const next = people.map((row) =>
      row._id === personId ? addPair(row, otherId)
        : row._id === otherId ? addPair(row, personId)
          : row);
    store.setQuery(peopleRef, {}, next);
  }) satisfies OptimisticUpdate<{ personId: string; otherId: string }>,

  setChatFavorite: ((store, { conversationId, is_favorite }) => {
    patchConversationCrm(store, conversationId, (crm) => ({ ...crm, is_favorite }));
  }) satisfies OptimisticUpdate<{ conversationId: ConversationId; is_favorite: boolean }>,

  setChatPriority: ((store, { conversationId, priority }) => {
    const next = priority == null ? undefined : clampPriority(priority);
    patchConversationCrm(store, conversationId, (crm) => {
      const updated = { ...crm };
      if (next === undefined) delete updated.priority;
      else updated.priority = next;
      return updated;
    });
  }) satisfies OptimisticUpdate<{ conversationId: ConversationId; priority?: Priority | null }>,

  addChatTag: ((store, { conversationId, tag }) => {
    const normalized = tag.trim().toLowerCase();
    if (!normalized) return;
    let added = false;
    patchConversationCrm(store, conversationId, (crm) => {
      if (crm.tags.includes(normalized)) return crm;
      added = true;
      return { ...crm, tags: [...crm.tags, normalized].sort() };
    });
    if (added) adjustTagCount(store, normalized, 1);
  }) satisfies OptimisticUpdate<{ conversationId: ConversationId; tag: string }>,

  removeChatTag: ((store, { conversationId, tag }) => {
    const normalized = tag.trim().toLowerCase();
    let removed = false;
    patchConversationCrm(store, conversationId, (crm) => {
      if (!crm.tags.includes(normalized)) return crm;
      removed = true;
      return { ...crm, tags: crm.tags.filter((t) => t !== normalized) };
    });
    if (removed) adjustTagCount(store, normalized, -1);
  }) satisfies OptimisticUpdate<{ conversationId: ConversationId; tag: string }>,

  linkEvent: ((store, { personId, conversationId, airtable_event_id, event_name, start_date }) => {
    const link: EventLink = {
      id: airtable_event_id,
      name: event_name,
      linkId: `optimistic-link-${airtable_event_id}`,
      ...(start_date ? { start_date } : {}),
    };
    const upsert = (events: EventLink[]): EventLink[] => {
      const idx = events.findIndex((e) => e.id === airtable_event_id);
      if (idx >= 0) return events.map((e, i) => (i === idx ? { ...e, name: event_name, ...(start_date ? { start_date } : {}) } : e));
      return [...events, link];
    };
    if (personId) {
      patchWhoIsByPerson(store, personId, (cur) => ({ ...cur, events: upsert(cur.events) }));
      patchListedPerson(store, personId, (row) => ({ ...row, events: upsert(row.events ?? []) }));
    } else if (conversationId) {
      patchConversationCrm(store, conversationId, (crm) => ({ ...crm, events: upsert(crm.events) }));
    }
  }) satisfies OptimisticUpdate<{
    personId?: string;
    conversationId?: ConversationId;
    airtable_event_id: string;
    event_name: string;
    start_date?: string;
  }>,

  unlinkEvent: ((store, { linkId }) => {
    const whoRef = whoIsRef();
    for (const { args, value } of store.getAllQueries(whoRef)) {
      if (value?.found && value.events.some((e) => e.linkId === linkId)) {
        store.setQuery(whoRef, args, { ...value, events: value.events.filter((e) => e.linkId !== linkId) });
      }
    }
    const peopleRef = listPeopleRef();
    const people = store.getQuery(peopleRef, {});
    if (people && people.some((row) => row.events?.some((e) => e.linkId === linkId))) {
      store.setQuery(
        peopleRef,
        {},
        people.map((row) => (row.events?.some((e) => e.linkId === linkId)
          ? { ...row, events: row.events.filter((e) => e.linkId !== linkId) }
          : row)),
      );
    }
    const crmRef = chatCrmRef();
    for (const { args, value } of store.getAllQueries(crmRef)) {
      if (!value) continue;
      let changed = false;
      const next: Record<string, ChatCrm> = {};
      for (const [id, crm] of Object.entries(value)) {
        if (crm.events.some((e) => e.linkId === linkId)) {
          changed = true;
          next[id] = { ...crm, events: crm.events.filter((e) => e.linkId !== linkId) };
        } else {
          next[id] = crm;
        }
      }
      if (changed) store.setQuery(crmRef, args, next);
    }
  }) satisfies OptimisticUpdate<{ linkId: string }>,
};
