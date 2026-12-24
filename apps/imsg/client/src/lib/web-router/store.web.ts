import { createContext, useContext, useSyncExternalStore } from "react";

export type RouteParams = Record<string, string | string[] | undefined>;
export type Href = string | { readonly pathname: string; readonly params?: Record<string, string | number | boolean | undefined> };

export interface RouteState {
  readonly pathname: string;
  readonly params: Record<string, string>;
  readonly index: number;
}

export interface StackEntry {
  readonly key: string;
  readonly url: string;
  readonly index: number;
  readonly pathname: string;
  readonly params: Record<string, string>;
}

export interface StackSnapshot {
  readonly current: RouteState;
  readonly stack: readonly StackEntry[];
}

export const LocalParamsContext = createContext<Record<string, string> | null>(null);

export function normalizePathname(raw: string): string {
  const pathOnly = raw.split("?", 1)[0]?.split("#", 1)[0] ?? "/";
  const prefixed = pathOnly.startsWith("/") ? pathOnly : `/${pathOnly}`;
  const withoutTabs = prefixed.replace(/^\/\(tabs\)(?:\/index)?(?=\/|$)/, "");
  if (withoutTabs === "" || withoutTabs === "/index") return "/";
  return withoutTabs.length > 1 ? withoutTabs.replace(/\/+$/, "") : withoutTabs;
}

export function formatHref(href: Href): string {
  if (typeof href === "string") {
    const [pathPart, queryPart] = href.split("?", 2);
    const norm = normalizePathname(pathPart ?? "/");
    return queryPart ? `${norm}?${queryPart}` : norm;
  }
  const params: Record<string, string> = {};
  if (href.params) {
    for (const [key, value] of Object.entries(href.params)) {
      if (value !== undefined) params[key] = String(value);
    }
  }
  let path = normalizePathname(href.pathname);
  path = path.replace(/\[([^\]]+)\]/g, (_match, key: string) => {
    const value = params[key];
    delete params[key];
    return value !== undefined ? encodeURIComponent(value) : "";
  });
  path = normalizePathname(path);
  const search = new URLSearchParams(params).toString();
  return search ? `${path}?${search}` : path;
}

export function parseLocation(pathnameRaw: string, searchRaw: string): { pathname: string; params: Record<string, string> } {
  const pathname = normalizePathname(pathnameRaw);
  const params: Record<string, string> = {};
  const query = new URLSearchParams(searchRaw);
  for (const [key, value] of query.entries()) {
    params[key] = value;
  }
  const convMatch = pathname.match(/^\/c\/(.+)$/);
  if (convMatch && convMatch[1] !== "[conversationId]") {
    try {
      params.conversationId = decodeURIComponent(convMatch[1]!);
    } catch {
      params.conversationId = convMatch[1]!;
    }
  }
  const guidMatch = pathname.match(/^\/chat\/(.+)$/);
  if (guidMatch && guidMatch[1] !== "[guid]") {
    try {
      params.guid = decodeURIComponent(guidMatch[1]!);
    } catch {
      params.guid = guidMatch[1]!;
    }
  }
  return { pathname, params };
}

function parseUrl(url: string): { pathname: string; params: Record<string, string> } {
  const [pathPart, queryPart] = url.split("?", 2);
  return parseLocation(pathPart ?? "/", queryPart ? `?${queryPart}` : "");
}

function sameRoute(a: RouteState, b: RouteState): boolean {
  if (a.pathname !== b.pathname || a.index !== b.index) return false;
  const aKeys = Object.keys(a.params);
  const bKeys = Object.keys(b.params);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (a.params[key] !== b.params[key]) return false;
  }
  return true;
}

function readWindowUrl(): string {
  if (typeof window === "undefined") return "/";
  return `${normalizePathname(window.location.pathname)}${window.location.search}`;
}

function readWindowRoute(fallbackIndex = 0): RouteState {
  if (typeof window === "undefined") return { pathname: "/", params: {}, index: 0 };
  const parsed = parseLocation(window.location.pathname, window.location.search);
  const rawIdx = (window.history.state as { __commaIdx?: unknown } | null)?.__commaIdx;
  const index = typeof rawIdx === "number" && Number.isFinite(rawIdx) ? rawIdx : fallbackIndex;
  return { ...parsed, index };
}

let entrySeq = 0;
function makeEntry(url: string, index: number): StackEntry {
  return { key: `route-${++entrySeq}`, url, index, ...parseUrl(url) };
}

let current: RouteState = readWindowRoute();
let browserIndex = current.index;
const entries: StackEntry[] = [];
const initialUrl = readWindowUrl();
entries[current.index] = makeEntry(initialUrl, current.index);
let snapshot: StackSnapshot = { current, stack: buildStack(current.index) };
let pendingBackSteps = 0;
let pendingDismissAll = false;
let backScheduled = false;
let pendingReplaceAfterBack: string | null = null;
const listeners = new Set<() => void>();

function buildStack(topIndex: number): readonly StackEntry[] {
  const out: StackEntry[] = [];
  for (let i = 0; i <= topIndex; i++) {
    const entry = entries[i];
    if (entry) out.push(entry);
  }
  return out;
}

function sameStack(a: readonly StackEntry[], b: readonly StackEntry[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]?.key !== b[i]?.key || a[i]?.url !== b[i]?.url) return false;
  }
  return true;
}

function notify(next: RouteState): void {
  const nextStack = buildStack(next.index);
  if (sameRoute(current, next) && sameStack(snapshot.stack, nextStack)) return;
  current = next;
  snapshot = { current, stack: nextStack };
  for (const listener of listeners) listener();
}

function onPopstate(): void {
  const url = readWindowUrl();
  const parsed = parseUrl(url);
  const sameLocation = sameRoute(current, { ...parsed, index: current.index });
  const next = readWindowRoute(sameLocation ? current.index : 0);
  browserIndex = next.index;
  pendingDismissAll = false;
  if (pendingReplaceAfterBack !== null) {
    const replaceUrl = pendingReplaceAfterBack;
    pendingReplaceAfterBack = null;
    entries[browserIndex] = makeEntry(replaceUrl, browserIndex);
    entries.length = browserIndex + 1;
    if (typeof window !== "undefined") {
      window.history.replaceState({ __commaIdx: browserIndex }, "", replaceUrl);
    }
    notify({ ...parseUrl(replaceUrl), index: browserIndex });
    return;
  }
  const existing = entries[next.index];
  if (!existing || existing.url !== url) {
    entries[next.index] = makeEntry(url, next.index);
  }
  notify(next);
}

let popstateBound = false;
function ensurePopstate(): void {
  if (popstateBound || typeof window === "undefined") return;
  popstateBound = true;
  window.addEventListener("popstate", onPopstate);
}

function subscribe(listener: () => void): () => void {
  ensurePopstate();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): StackSnapshot {
  return snapshot;
}

function flushPendingBack(): void {
  backScheduled = false;
  pendingDismissAll = false;
  const steps = pendingBackSteps;
  if (steps <= 0) return;
  pendingBackSteps = 0;
  browserIndex = Math.max(0, browserIndex - steps);
  if (typeof window !== "undefined") {
    window.history.go(-steps);
  }
}

function push(href: Href): void {
  const url = formatHref(href);
  pendingDismissAll = false;
  if (pendingBackSteps > 0) {
    // Supersede an unsent back() in the same tick so its async popstate never clobbers this route.
    const extraBack = pendingBackSteps - 1;
    pendingBackSteps = 0;
    const targetIdx = current.index + 1;
    entries.length = targetIdx;
    entries[targetIdx] = makeEntry(url, targetIdx);
    if (extraBack > 0) {
      pendingReplaceAfterBack = url;
      browserIndex = Math.max(0, browserIndex - extraBack);
      if (typeof window !== "undefined") {
        window.history.go(-extraBack);
      }
    } else {
      browserIndex = targetIdx;
      if (typeof window !== "undefined") {
        window.history.replaceState({ __commaIdx: targetIdx }, "", url);
      }
    }
    notify({ ...parseUrl(url), index: targetIdx });
    return;
  }
  const nextIdx = browserIndex + 1;
  browserIndex = nextIdx;
  entries.length = nextIdx;
  entries[nextIdx] = makeEntry(url, nextIdx);
  if (typeof window !== "undefined") {
    window.history.pushState({ __commaIdx: nextIdx }, "", url);
  }
  notify({ ...parseUrl(url), index: nextIdx });
}

function replace(href: Href): void {
  const url = formatHref(href);
  const keepUnwind = pendingDismissAll && pendingBackSteps > 0;
  pendingDismissAll = false;
  const idx = keepUnwind ? 0 : browserIndex;
  pendingReplaceAfterBack = keepUnwind ? url : null;
  if (!keepUnwind) pendingBackSteps = 0;
  entries[idx] = makeEntry(url, idx);
  entries.length = idx + 1;
  if (!keepUnwind && typeof window !== "undefined") {
    window.history.replaceState({ __commaIdx: idx }, "", url);
  }
  notify({ ...parseUrl(url), index: idx });
}

function canGoBack(): boolean {
  return current.index > 0;
}

function back(): void {
  if (!canGoBack()) {
    replace("/");
    return;
  }
  const targetIdx = current.index - 1;
  pendingBackSteps += 1;
  const targetEntry = entries[targetIdx];
  if (targetEntry !== undefined) {
    notify({ pathname: targetEntry.pathname, params: targetEntry.params, index: targetIdx });
  } else {
    notify({ ...current, index: targetIdx });
  }
  if (!backScheduled) {
    backScheduled = true;
    queueMicrotask(flushPendingBack);
  }
}

function dismissAll(): void {
  if (current.index <= 0) {
    replace("/");
    return;
  }
  const steps = current.index;
  const rootEntry = entries[0];
  if (!rootEntry || rootEntry.pathname !== "/") {
    pendingReplaceAfterBack = "/";
    entries[0] = makeEntry("/", 0);
  }
  entries.length = 1;
  pendingBackSteps += steps;
  pendingDismissAll = true;
  notify({ pathname: entries[0]!.pathname, params: entries[0]!.params, index: 0 });
  if (!backScheduled) {
    backScheduled = true;
    queueMicrotask(flushPendingBack);
  }
}

export const router = {
  push,
  replace,
  navigate: push,
  back,
  dismiss: back,
  dismissAll,
  canGoBack,
};

export function useStackState(): StackSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function usePathname(): string {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot).current.pathname;
}

export function useGlobalSearchParams<T extends RouteParams = Record<string, string>>(): T {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot).current.params as T;
}

export function useLocalSearchParams<T extends RouteParams = Record<string, string>>(): T {
  const local = useContext(LocalParamsContext);
  const globalParams = useSyncExternalStore(subscribe, getSnapshot, getSnapshot).current.params;
  return (local ?? globalParams) as T;
}
