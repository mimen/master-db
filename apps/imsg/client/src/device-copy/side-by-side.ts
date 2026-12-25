/**
 * Side-by-side comparator between the device copy and live Convex queries, with 10-second automatic
 * fallback (GOAL.md criterion 9 & "The switch").
 *
 * Privacy invariant: `comma.sideBySide.v1` in localStorage holds ONLY counts, timestamps, and
 * one-way hashed conversation IDs — never message text, names, handles, or raw IDs.
 */

import { VIEWS_VERSION } from "@shared/views-version";

export const SIDE_BY_SIDE_KEY = "comma.sideBySide.v1";
export const LONG_DIFF_MS = 10_000;
const KEEP_DAYS = 45;
const MAX_CONVERSATIONS_PER_DAY = 5_000;
const DEFAULT_FLUSH_MS = 2_000;

export type SideBySidePlatform = "imessage" | "slack" | "gmail";

export interface SideBySideDay {
  comparisons: number;
  conversations: string[];
  platforms: Record<SideBySidePlatform, number>;
  shortDiffs: number;
  longDiffs: number;
  fallenBackAt?: number;
}

/** What the server says about itself in `comma/copy:terms`. */
export interface ServerTerms {
  /** Which view code answers there (apps/imsg/shared/views-version.ts). */
  views: string;
  /** The copy version. An operator raises it to make every device fill again. */
  version: number;
}

export interface SideBySideRecord {
  version: 1;
  fallenBackAt?: number;
  /** The copy version at the fall back. A higher one lets this device read its copy again. */
  fallenBackVersion?: number;
  days: Record<string, SideBySideDay>;
}

export interface CompareInput {
  /** Stable key for the question being compared (e.g. "conversations", "messages:<id>:50"). */
  key: string;
  /** Raw conversation IDs included in this comparison; hashed before storage. A function when the list is long: it runs only for a comparison that counts. */
  conversationIds?: readonly string[] | (() => readonly string[]);
  /** Platforms covered by this comparison. */
  platforms?: readonly SideBySidePlatform[];
  copyValue: unknown;
  liveValue: unknown;
  /** True only while connected to Convex and the device copy is caught up. */
  ready: boolean;
}

export interface CompareResult {
  /** True when the screen may display the device copy; false means use the live Convex answer. */
  useCopy: boolean;
  /** True when the copy and live answers differed on this comparison. */
  differed: boolean;
  /** True once a > 10 s connected difference has tripped automatic fallback to the old path. */
  fallenBack: boolean;
}

export interface SideBySide {
  compare(input: CompareInput): CompareResult;
  clearKey(key: string): void;
  setReady(ready: boolean): void;
  isFallenBack(): boolean;
  subscribe(listener: () => void): () => void;
  plantDifference(key: string | null): void;
  clearFallback(): void;
  /**
   * What the server last said about itself, or null when it cannot say, because it is older than this page.
   * A server running other view code answers differently without the copy being wrong: a difference is still
   * corrected on screen, but not counted, and it does not end the use of the copy.
   */
  setServer(terms: ServerTerms | null): void;
  flush(): void;
  readRecord(): SideBySideRecord;
}

export type SideBySideStore = Pick<Storage, "getItem" | "setItem">;

export interface SideBySideDeps {
  store?: SideBySideStore | null;
  now?: () => number;
  after?: (ms: number, run: () => void) => () => void;
  flushAfterMs?: number;
  /** Optional hook returning true when a difference should be planted for `key`. */
  plantedDiff?: (key: string) => boolean;
  /** The view code in this page. */
  views?: string;
}

/** Deterministic 64-bit hex hash (two independent 32-bit FNV-1a lanes). Never reversible to a raw ID. */
export function hashConversationId(id: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const input = `comma-sbs:${id}`;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

/**
 * Drops `gmail.historyId` per `device-copy/port.ts`: Gmail moves historyId ~47k times/day without
 * notifying devices and no client code reads it.
 */
export function normalizeForCompare(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(normalizeForCompare);
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const v = record[key];
    if (v === undefined) continue;
    if (key === "gmail" && v !== null && typeof v === "object" && !Array.isArray(v)) {
      const gmail = v as Record<string, unknown>;
      const cleanGmail: Record<string, unknown> = {};
      for (const gk of Object.keys(gmail).sort()) {
        if (gk === "historyId" || gmail[gk] === undefined) continue;
        cleanGmail[gk] = normalizeForCompare(gmail[gk]);
      }
      out[key] = cleanGmail;
    } else {
      out[key] = normalizeForCompare(v);
    }
  }
  return out;
}

export function canonicalCompareJson(value: unknown): string {
  return JSON.stringify(normalizeForCompare(value));
}

/**
 * A number for each text a row has read as, so a list of thousands is compared by its numbers. It changes one row at a
 * time, and the others keep their object, so only that one is read again.
 */
let numbers = new Map<string, number>();
let numberOf = new WeakMap<object, number>();
let next = 0;
const NUMBERS_KEPT = 50_000;
function rowNumber(row: unknown): number {
  const known = row !== null && typeof row === "object" ? numberOf.get(row) : undefined;
  if (known !== undefined) return known;
  const text = canonicalCompareJson(row);
  let number = numbers.get(text);
  if (number === undefined) numbers.set(text, number = next++);
  if (row !== null && typeof row === "object") numberOf.set(row, number);
  return number;
}

/** Equal for two values exactly when their canonical JSON is. */
export function compareKeys(a: unknown, b: unknown): [string, string] {
  if (numbers.size > NUMBERS_KEPT) {
    numbers = new Map();
    numberOf = new WeakMap();
  }
  const key = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(rowNumber).join()}]`;
    if (value !== null && typeof value === "object" && "rows" in value && Array.isArray(value.rows)) {
      const { rows, ...rest } = value;
      return `[${rows.map(rowNumber).join()}]${canonicalCompareJson(rest)}`;
    }
    return canonicalCompareJson(value);
  };
  return [key(a), key(b)];
}

function dayKey(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function emptyDay(): SideBySideDay {
  return {
    comparisons: 0,
    conversations: [],
    platforms: { imessage: 0, slack: 0, gmail: 0 },
    shortDiffs: 0,
    longDiffs: 0,
  };
}

function parseRecord(store: SideBySideStore | null): SideBySideRecord {
  if (!store) return { version: 1, days: {} };
  try {
    const raw: unknown = JSON.parse(store.getItem(SIDE_BY_SIDE_KEY) ?? "null");
    if (raw !== null && typeof raw === "object" && "version" in raw && raw.version === 1 && "days" in raw && raw.days !== null && typeof raw.days === "object") {
      return raw as SideBySideRecord;
    }
  } catch {
    // Unreadable storage starts fresh.
  }
  return { version: 1, days: {} };
}

function defaultAfter(ms: number, run: () => void): () => void {
  const id = setTimeout(run, ms);
  return () => clearTimeout(id);
}

function inferPlatforms(value: unknown): SideBySidePlatform[] {
  const seen = new Set<SideBySidePlatform>();
  const scan = (item: unknown) => {
    if (!item || typeof item !== "object") return;
    const p = (item as { platform?: unknown }).platform;
    if (p === "imessage" || p === "slack" || p === "gmail") seen.add(p);
  };
  if (Array.isArray(value)) for (const item of value) scan(item);
  else scan(value);
  return [...seen];
}

export function createSideBySide(deps: SideBySideDeps = {}): SideBySide {
  const store = deps.store !== undefined ? deps.store : (typeof localStorage === "undefined" ? null : localStorage);
  const now = deps.now ?? (() => Date.now());
  const after = deps.after ?? defaultAfter;
  const flushAfterMs = deps.flushAfterMs ?? DEFAULT_FLUSH_MS;

  let record = parseRecord(store);
  let fallenBack = record.fallenBackAt !== undefined;
  let plantedKey: string | null = null;
  const views = deps.views ?? VIEWS_VERSION;
  let server: ServerTerms | null = null;
  let sameViews = true;
  let dirty = false;
  let cancelFlush: (() => void) | null = null;

  const listeners = new Set<() => void>();
  const activeDiffs = new Map<string, { startedAt: number; cancel: () => void }>();
  const lastSignature = new Map<string, string>();
  const dayConvSets = new Map<string, Set<string>>();
  /** The IDs of each day before they were hashed, so a list of thousands is hashed once a day and not at every change. In memory only. */
  const dayRawIds = new Map<string, Set<string>>();
  /** The two values last compared under a key, and how they read. A screen that draws again compares the same two. */
  const lastRead = new Map<string, { copyValue: unknown; liveValue: unknown; keys: [string, string] }>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const todayBucket = (): SideBySideDay => {
    const key = dayKey(now());
    let day = record.days[key];
    if (!day) {
      day = emptyDay();
      record.days[key] = day;
    }
    if (!dayConvSets.has(key)) dayConvSets.set(key, new Set(day.conversations));
    return day;
  };

  const persistNow = () => {
    if (cancelFlush) {
      cancelFlush();
      cancelFlush = null;
    }
    dirty = false;
    if (!store) return;
    const kept = Object.entries(record.days).sort(([a], [b]) => b.localeCompare(a)).slice(0, KEEP_DAYS);
    const { fallenBackAt, fallenBackVersion } = record;
    record = {
      version: 1,
      ...(fallenBackAt !== undefined ? { fallenBackAt } : {}),
      ...(fallenBackVersion !== undefined ? { fallenBackVersion } : {}),
      days: Object.fromEntries(kept),
    };
    try {
      store.setItem(SIDE_BY_SIDE_KEY, JSON.stringify(record));
    } catch {
      // Full disk drops counters without interrupting the app.
    }
  };

  const schedulePersist = () => {
    dirty = true;
    if (flushAfterMs <= 0) {
      persistNow();
      return;
    }
    if (!cancelFlush) cancelFlush = after(flushAfterMs, persistNow);
  };

  const recordComparison = (conversationIds?: CompareInput["conversationIds"], platforms?: readonly SideBySidePlatform[], copyValue?: unknown) => {
    const key = dayKey(now());
    const day = todayBucket();
    day.comparisons++;
    const ids = typeof conversationIds === "function" ? conversationIds() : conversationIds;
    if (ids?.length) {
      const seen = dayConvSets.get(key)!;
      let raw = dayRawIds.get(key);
      if (!raw) dayRawIds.set(key, raw = new Set());
      for (const rawId of ids) {
        if (raw.has(rawId)) continue;
        if (seen.size >= MAX_CONVERSATIONS_PER_DAY) break;
        raw.add(rawId);
        const hashed = hashConversationId(rawId);
        if (!seen.has(hashed)) {
          seen.add(hashed);
          day.conversations.push(hashed);
        }
      }
    }
    const inferred = platforms ?? inferPlatforms(copyValue);
    for (const platform of inferred) day.platforms[platform]++;
    schedulePersist();
  };

  const tripLongDiff = (key: string, deferNotify = false) => {
    const active = activeDiffs.get(key);
    if (active) {
      active.cancel();
      activeDiffs.delete(key);
    }
    if (fallenBack) return;
    const at = now();
    const day = todayBucket();
    day.longDiffs++;
    day.fallenBackAt = at;
    record.fallenBackAt = at;
    if (server) record.fallenBackVersion = server.version;
    fallenBack = true;
    for (const entry of activeDiffs.values()) entry.cancel();
    activeDiffs.clear();
    persistNow();
    if (deferNotify) queueMicrotask(notify);
    else notify();
  };

  const isPlanted = (key: string): boolean => {
    if (plantedKey !== null && (plantedKey === "*" || plantedKey === key)) return true;
    return deps.plantedDiff?.(key) ?? false;
  };

  const cancelAllActive = () => {
    for (const entry of activeDiffs.values()) entry.cancel();
    activeDiffs.clear();
  };

  const clearFallback = () => {
    cancelAllActive();
    fallenBack = false;
    delete record.fallenBackAt;
    delete record.fallenBackVersion;
    persistNow();
    notify();
  };

  return {
    compare({ key, conversationIds, platforms, copyValue, liveValue, ready }: CompareInput): CompareResult {
      if (fallenBack) return { useCopy: false, differed: false, fallenBack: true };
      if (!ready) {
        const active = activeDiffs.get(key);
        if (active) {
          active.cancel();
          activeDiffs.delete(key);
        }
        return { useCopy: true, differed: false, fallenBack: false };
      }

      const planted = isPlanted(key);
      const read = lastRead.get(key);
      const [copyJson, liveJson] = read && read.copyValue === copyValue && read.liveValue === liveValue ? read.keys : compareKeys(copyValue, liveValue);
      lastRead.set(key, { copyValue, liveValue, keys: [copyJson, liveJson] });
      const equal = !planted && copyJson === liveJson;
      if (!sameViews) return { useCopy: equal, differed: !equal, fallenBack: false };
      const sig = `${planted ? "P" : "E"}:${copyJson}\0${liveJson}`;
      const isNewSample = lastSignature.get(key) !== sig;
      if (isNewSample) {
        lastSignature.set(key, sig);
        recordComparison(conversationIds, platforms, copyValue);
      }

      if (equal) {
        const active = activeDiffs.get(key);
        if (active) {
          active.cancel();
          activeDiffs.delete(key);
          if (now() - active.startedAt > LONG_DIFF_MS) {
            tripLongDiff(key, true);
            return { useCopy: false, differed: true, fallenBack: true };
          }
          todayBucket().shortDiffs++;
          schedulePersist();
        }
        return { useCopy: true, differed: false, fallenBack: false };
      }

      const active = activeDiffs.get(key);
      if (!active) {
        const startedAt = now();
        const cancel = after(LONG_DIFF_MS + 1, () => tripLongDiff(key));
        activeDiffs.set(key, { startedAt, cancel });
      } else if (now() - active.startedAt > LONG_DIFF_MS) {
        tripLongDiff(key, true);
        return { useCopy: false, differed: true, fallenBack: true };
      }
      return { useCopy: false, differed: true, fallenBack };
    },

    clearKey(key: string): void {
      const active = activeDiffs.get(key);
      if (active) {
        active.cancel();
        activeDiffs.delete(key);
        if (!fallenBack) {
          todayBucket().shortDiffs++;
          schedulePersist();
        }
      }
      lastSignature.delete(key);
      lastRead.delete(key);
    },

    setReady(ready: boolean): void {
      if (!ready) cancelAllActive();
    },

    isFallenBack(): boolean {
      return fallenBack;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    plantDifference(key: string | null): void {
      plantedKey = key;
      lastSignature.clear();
      notify();
    },

    clearFallback,

    setServer(terms: ServerTerms | null): void {
      server = terms;
      sameViews = terms?.views === views;
      if (!sameViews) {
        cancelAllActive();
        lastSignature.clear();
      }
      if (!terms || !fallenBack) return;
      if (record.fallenBackVersion === undefined) {
        record.fallenBackVersion = terms.version;
        persistNow();
      } else if (terms.version > record.fallenBackVersion) clearFallback();
    },

    flush(): void {
      if (dirty) persistNow();
    },

    readRecord(): SideBySideRecord {
      return structuredClone(record);
    },
  };
}

let shared: SideBySide | null = null;

/** Singleton side-by-side comparator for the web/Mac page. */
export function sharedSideBySide(): SideBySide {
  if (!shared) {
    shared = createSideBySide();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") shared?.flush();
      });
    }
    if (typeof window !== "undefined") {
      Object.assign(window, {
        __commaSideBySide: {
          plantDifference: (key: string | null) => shared?.plantDifference(key),
          clearFallback: () => shared?.clearFallback(),
          status: () => ({ fallenBack: shared?.isFallenBack() ?? false, record: shared?.readRecord() }),
        },
      });
    }
  }
  return shared;
}
