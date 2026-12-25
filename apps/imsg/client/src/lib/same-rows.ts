import type { ChatSummary } from "@shared/types";

type Fields = Record<string, unknown>;

/** Equal field by field, whatever order the fields are in. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameValue((a as Fields)[key], (b as Fields)[key]));
}

/** `next`, or `last` itself when it holds the same rows in the same order, so what hangs off the list does nothing. */
export function sameList<List extends readonly unknown[] | null>(last: List, next: List): List {
  return last && next && last.length === next.length && next.every((row, index) => row === last[index]) ? last : next;
}

/**
 * What `make` says of a row, as one object per conversation for as long as it says the same. The device copy and the
 * server hand over rows of their own, and one read reaches the list four times: on this device, as Convex's instant
 * update, as the server's confirmation and in the copy. All four say the same, so they are one object, and one redraw.
 */
export function sharedBy<Row extends object, Made extends object>(idOf: (row: Row) => string, make: (row: Row) => Made): (row: Row) => Made {
  const ofRow = new WeakMap<Row, Made>();
  const latest = new Map<string, Made>();
  return (row) => {
    const known = ofRow.get(row);
    if (known) return known;
    const next = make(row);
    const last = latest.get(idOf(row));
    const made = last && sameValue(last, next) ? last : next;
    latest.set(idOf(row), made);
    ofRow.set(row, made);
    return made;
  };
}

type Naming = Pick<ChatSummary, "conversationId" | "displayName" | "isGroup" | "participants" | "route">;

/** What tells two conversations of one name apart. A read or a new message changes none of it. */
export const namingOf = ({ conversationId, displayName, isGroup, participants, route }: ChatSummary): Naming =>
  ({ conversationId, displayName, isGroup, participants, route });

/** Rows with something added to some of them. A row comes back as the same object while it and what was added are the same. */
export function joining<Extra extends object>(add: (chat: ChatSummary, extra: Extra) => ChatSummary) {
  const joined = new WeakMap<ChatSummary, { extra: Extra; row: ChatSummary }>();
  return (chat: ChatSummary, extra: Extra | undefined): ChatSummary => {
    if (!extra) return chat;
    const last = joined.get(chat);
    if (last && sameValue(last.extra, extra)) return last.row;
    const row = add(chat, extra);
    joined.set(chat, { extra, row });
    return row;
  };
}
