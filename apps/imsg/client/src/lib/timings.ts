/**
 * How long this device's own waits took, kept on the device: numbers only, no names, ids or text.
 * Read it with `localStorage.getItem("comma.timings.v1")`.
 */
import { afterPaint } from "./after-paint";

/** open: press to messages. wake: noticing a dead connection to fresh data. search: last key to results. */
export type Wait = "open" | "wake" | "search";
type Day = Partial<Record<Wait, number[]>>;
export type Timings = { version: 1; days: Record<string, Day> };

export const TIMINGS_KEY = "comma.timings.v1";
const KEEP_DAYS = 45;
const MAX_PER_DAY = 400;
const SAVE_AFTER_MS = 30_000;

type Store = Pick<Storage, "getItem" | "setItem">;

function read(store: Store): Timings {
  try {
    const value: unknown = JSON.parse(store.getItem(TIMINGS_KEY) ?? "null");
    if (value !== null && typeof value === "object" && "version" in value && value.version === 1 && "days" in value) return value as Timings;
  } catch {
    // An unreadable record starts over.
  }
  return { version: 1, days: {} };
}

/** Adds to what is stored, so two windows never overwrite each other's day. */
export function saveTimings(store: Store, waits: readonly (readonly [Wait, number])[], now: Date): void {
  const { days } = read(store);
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const day = days[today] ??= {};
  for (const [wait, ms] of waits) {
    const list = day[wait] ??= [];
    if (list.length < MAX_PER_DAY) list.push(Math.round(ms));
  }
  const kept = Object.entries(days).sort(([a], [b]) => b.localeCompare(a)).slice(0, KEEP_DAYS);
  try {
    store.setItem(TIMINGS_KEY, JSON.stringify({ version: 1, days: Object.fromEntries(kept) } satisfies Timings));
  } catch {
    // A full disk loses a few numbers, nothing else.
  }
}

const pending: [Wait, number][] = [];
let saving: ReturnType<typeof setTimeout> | null = null;

function flush(): void {
  if (saving !== null) clearTimeout(saving);
  saving = null;
  if (pending.length === 0 || typeof localStorage === "undefined") return;
  saveTimings(localStorage, pending.splice(0), new Date());
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
}

export function recordWait(wait: Wait, ms: number): void {
  if (typeof document === "undefined") return;
  pending.push([wait, ms]);
  saving ??= setTimeout(flush, SAVE_AFTER_MS);
}

/** Starts a wait; the returned function records it once what it waited for has painted. */
export function startWait(wait: Wait): () => void {
  const start = Date.now();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    afterPaint(() => recordWait(wait, Date.now() - start));
  };
}
