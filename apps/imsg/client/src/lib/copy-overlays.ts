import { useSyncExternalStore } from "react";
import type { ConversationId } from "@shared/types";
import type { ConvexConversation } from "./convex-adapters";

export interface CopyOverlayEntry {
  readonly token: number;
  readonly conversationId: ConversationId;
  readonly apply: (row: ConvexConversation) => ConvexConversation;
  readonly restoreEmail?: boolean;
}

export interface CopyOverlayOptions {
  readonly restoreEmail?: boolean;
}

let nextToken = 0;
let entries: readonly CopyOverlayEntry[] = [];
const listeners = new Set<() => void>();
const knownEmails = new Map<ConversationId, ConvexConversation>();

const notify = () => {
  for (const fn of listeners) fn();
};

/** Registers an in-flight optimistic row transform for `conversationId`; call the returned release in `finally`. */
export function addCopyOverlay(
  conversationId: ConversationId,
  apply: (row: ConvexConversation) => ConvexConversation,
  opts?: CopyOverlayOptions,
): () => void {
  const token = ++nextToken;
  const entry: CopyOverlayEntry = {
    token,
    conversationId,
    apply,
    ...(opts?.restoreEmail ? { restoreEmail: true } : {}),
  };
  entries = [...entries, entry];
  notify();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    entries = entries.filter((item) => item.token !== token);
    notify();
  };
}

/** Runs a mutation while its optimistic overlay is active, removing only its own token in `finally`. */
export async function withCopyOverlay<T>(
  conversationId: ConversationId,
  apply: (row: ConvexConversation) => ConvexConversation,
  run: () => Promise<T>,
  opts?: CopyOverlayOptions,
): Promise<T> {
  const release = addCopyOverlay(conversationId, apply, opts);
  try {
    return await run();
  } finally {
    release();
  }
}

/** Remembers a Gmail row so optimistic `unsettle` / `unsnooze` can restore an archived email thread into `emailThreads`. */
export function rememberCopyEmailRow(row: ConvexConversation | null | undefined): void {
  if (row && row.platform === "gmail") {
    knownEmails.set(row._id, row);
  }
}

function subscribeCopyOverlays(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getCopyOverlays(): readonly CopyOverlayEntry[] {
  return entries;
}

const NONE: readonly CopyOverlayEntry[] = [];
const none = () => NONE;

/**
 * Subscribes to active in-flight conversation overlays via `useSyncExternalStore` (zero `useEffect`s). `needed` is false
 * for a reader whose row comes from the list, which has them applied: every read, settle and pin would draw it again.
 */
export function useCopyOverlays(needed = true): readonly CopyOverlayEntry[] {
  const read = needed ? getCopyOverlays : none;
  return useSyncExternalStore(subscribeCopyOverlays, read, read);
}

/** Applies all active overlays for `row._id` in registration order; returns `row` untouched when none match. */
export function applyCopyOverlayToRow(
  row: ConvexConversation | null | undefined,
  overlays: readonly CopyOverlayEntry[],
): ConvexConversation | null | undefined {
  if (!row) return row;
  if (row.platform === "gmail") knownEmails.set(row._id, row);
  if (overlays.length === 0) return row;
  let next = row;
  for (const overlay of overlays) {
    if (overlay.conversationId === row._id) next = overlay.apply(next);
  }
  return next;
}

/** Applies active overlays to a conversation list; untouched rows preserve object identity. */
export function applyCopyOverlays(
  rows: readonly ConvexConversation[] | null,
  overlays: readonly CopyOverlayEntry[],
): ConvexConversation[] | null {
  if (!rows) return null;
  if (overlays.length === 0) return rows as ConvexConversation[];
  let changed = false;
  const out = rows.map((row) => {
    const next = applyCopyOverlayToRow(row, overlays) as ConvexConversation;
    if (next !== row) changed = true;
    return next;
  });
  return changed ? out : (rows as ConvexConversation[]);
}

/**
 * Applies active overlays to `emailThreads`, matching `conversation-state.ts`'s `patchRow(..., restoreEmail)`:
 * patches listed threads in place and restores a known archived Gmail thread on `unsettle` / `unsnooze`.
 */
export function applyCopyEmailOverlays(
  rows: readonly ConvexConversation[] | null,
  overlays: readonly CopyOverlayEntry[],
): ConvexConversation[] | null {
  if (!rows) return null;
  for (const row of rows) {
    if (row.platform === "gmail") knownEmails.set(row._id, row);
  }
  if (overlays.length === 0) return rows as ConvexConversation[];
  const base = applyCopyOverlays(rows, overlays)!;
  const present = new Set(base.map((row) => row._id));
  const restored: ConvexConversation[] = [];
  const restoredIds = new Set<ConversationId>();
  for (const overlay of overlays) {
    if (!overlay.restoreEmail || present.has(overlay.conversationId) || restoredIds.has(overlay.conversationId)) continue;
    const known = knownEmails.get(overlay.conversationId);
    if (!known) continue;
    restoredIds.add(overlay.conversationId);
    restored.push(applyCopyOverlayToRow(known, overlays) as ConvexConversation);
  }
  if (restored.length === 0) return base;
  return [...restored, ...base].sort((a, b) => (b.lastMessage?.dateCreated ?? 0) - (a.lastMessage?.dateCreated ?? 0));
}

export function resetCopyOverlaysForTests(): void {
  entries = [];
  knownEmails.clear();
  notify();
}
