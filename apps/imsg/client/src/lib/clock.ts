import { useSyncExternalStore } from "react";

interface SharedClock {
  subscribe(listener: () => void): () => void;
  getSnapshot(): number;
}

function createClock(intervalMs: number): SharedClock {
  let now = Date.now();
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | null = null;

  return {
    subscribe(listener) {
      if (listeners.size === 0) {
        now = Date.now();
        timer = setInterval(() => {
          now = Date.now();
          for (const current of listeners) current();
        }, intervalMs);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && timer !== null) {
          clearInterval(timer);
          timer = null;
        }
      };
    },
    getSnapshot() {
      return now;
    },
  };
}

const noopSubscribe = (): (() => void) => () => {};
const minuteClock = createClock(60_000);
const secondClock = createClock(1_000);

/** Shared minute-resolution clock backed by one interval while any subscriber is mounted. */
export function useMinuteClock(): number {
  return useSyncExternalStore(minuteClock.subscribe, minuteClock.getSnapshot, minuteClock.getSnapshot);
}

/** Shared second-resolution clock that runs only while at least one caller enables it. */
export function useSecondClock(enabled = true): number {
  return useSyncExternalStore(
    enabled ? secondClock.subscribe : noopSubscribe,
    secondClock.getSnapshot,
    secondClock.getSnapshot,
  );
}

export { createClock };
