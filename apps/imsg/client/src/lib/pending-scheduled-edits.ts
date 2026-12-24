import type { ScheduledMessageStatus } from "@shared/types";
import { useMemo, useSyncExternalStore } from "react";

/**
 * Pending text/time edits on scheduled messages, by Convex row id. Kept separate from
 * `pending-scheduled.ts` so the sidebar's first-visit count bundle does not pull edit code.
 * Confirmed edits stop overlaying once the mirror matches the edited text and sendAt.
 */
export interface PendingScheduledEdit {
  readonly text: string;
  readonly sendAt: number;
  readonly confirmed: boolean;
}
export type PendingScheduledEdits = ReadonlyMap<string, PendingScheduledEdit>;

type Row = { readonly _id: string; readonly status: ScheduledMessageStatus; readonly text?: string; readonly sendAt?: number; readonly error?: string };

/** `rows` with pending text/time edits applied. Returns `rows` itself when no row changes. */
export function applyPendingScheduledEdits<T extends Row>(rows: T[], edits: PendingScheduledEdits): T[] {
  if (edits.size === 0) return rows;
  let changed = false;
  const next = rows.map((row) => {
    const edit = edits.get(row._id);
    if (!edit) return row;
    if (edit.confirmed && row.text === edit.text && row.sendAt === edit.sendAt) return row;
    changed = true;
    return { ...row, text: edit.text, sendAt: edit.sendAt, status: "pending" as ScheduledMessageStatus, error: undefined };
  });
  return changed ? next : rows;
}

/** Drops confirmed edits once the mirror reflects the new text and time (or the row left). */
export function retirePendingScheduledEdits(edits: PendingScheduledEdits, rows: readonly Row[]): PendingScheduledEdits {
  if (edits.size === 0) return edits;
  const byId = new Map(rows.map((row) => [row._id, row]));
  const done = [...edits].filter(([id, edit]) => {
    if (!edit.confirmed) return false;
    const row = byId.get(id);
    return !row || (row.text === edit.text && row.sendAt === edit.sendAt);
  });
  if (done.length === 0) return edits;
  const next = new Map(edits);
  for (const [id] of done) next.delete(id);
  return next;
}

let pendingEdits: PendingScheduledEdits = new Map();
const listeners = new Set<() => void>();

function publishEdits(next: PendingScheduledEdits): void {
  if (next === pendingEdits) return;
  pendingEdits = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Shows the edited text and send time at once; rolls back to any prior pending edit if the server refuses. */
export function pendScheduledEdit(id: string, edit: { readonly text: string; readonly sendAt: number }): { confirm(): void; rollback(): void } {
  const previous = pendingEdits.get(id);
  const entry: PendingScheduledEdit = { ...edit, confirmed: false };
  publishEdits(new Map(pendingEdits).set(id, entry));
  const settle = (keep: boolean) => {
    if (pendingEdits.get(id) !== entry) return;
    const next = new Map(pendingEdits);
    if (keep) next.set(id, { ...edit, confirmed: true });
    else if (previous) next.set(id, previous);
    else next.delete(id);
    publishEdits(next);
  };
  return { confirm: () => settle(true), rollback: () => settle(false) };
}

export function getPendingScheduledEdits(): PendingScheduledEdits {
  return pendingEdits;
}

/** Overlays pending scheduled edits onto `rows` and schedules retirement once the mirror matches. */
export function usePendingScheduledEdits<T extends Row>(rows: T[] | undefined): T[] | undefined {
  const current = useSyncExternalStore(subscribe, () => pendingEdits, () => pendingEdits);
  return useMemo(() => {
    if (!rows) return rows;
    const retired = retirePendingScheduledEdits(current, rows);
    if (retired !== current) queueMicrotask(() => publishEdits(retirePendingScheduledEdits(pendingEdits, rows)));
    return applyPendingScheduledEdits(rows, retired);
  }, [rows, current]);
}

export function resetPendingScheduledEditsForTests(): void {
  pendingEdits = new Map();
}
