import { useCallback, useSyncExternalStore } from "react";

import { type GuestListEvent, useUpcomingGuestLists } from "@/lib/identity";

let cachedEvents: GuestListEvent[] | null = null;
let loadedOnce = false;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(next: GuestListEvent[]): void {
  cachedEvents = next;
  loadedOnce = true;
  for (const listener of listeners) listener();
}

/** Milad's upcoming guest lists, loaded once on first subscriber. Null while loading; a failed load reads as none, so the section stays hidden. */
export function useGuestLists(): { events: GuestListEvent[] | null; update: (event: GuestListEvent) => void } {
  const load = useUpcomingGuestLists();
  const subscribe = useCallback((listener: () => void) => {
    listeners.add(listener);
    if (!loadedOnce && !inFlight) {
      inFlight = load()
        .then((next) => emit(next), () => emit([]))
        .finally(() => {
          inFlight = null;
        });
    }
    return () => {
      listeners.delete(listener);
    };
  }, [load]);
  const events = useSyncExternalStore(subscribe, () => cachedEvents, () => cachedEvents);
  const update = useCallback((next: GuestListEvent) => {
    if (!cachedEvents) return;
    emit(cachedEvents.map((e) => (e.eventId === next.eventId ? next : e)));
  }, []);
  return { events, update };
}
