import { useCallback, useSyncExternalStore } from "react";

import { type GuestListEvent, useUpcomingGuestLists } from "@/lib/identity";

let cachedEvents: GuestListEvent[] | null = null;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(next: GuestListEvent[]): void {
  cachedEvents = next;
  for (const listener of listeners) listener();
}

/** Milad's upcoming guest lists, refreshed whenever a subscriber opens while serving the last snapshot immediately. Null while loading; a failed first load reads as none, so the section stays hidden. */
export function useGuestLists(): { events: GuestListEvent[] | null; update: (event: GuestListEvent) => void } {
  const load = useUpcomingGuestLists();
  const subscribe = useCallback((listener: () => void) => {
    const first = listeners.size === 0;
    listeners.add(listener);
    if (first && !inFlight) {
      inFlight = load()
        .then(
          (next) => emit(next),
          () => {
            if (cachedEvents === null) emit([]);
          },
        )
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
