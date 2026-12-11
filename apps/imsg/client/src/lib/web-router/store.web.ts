import { useSyncExternalStore } from "react";

export type RouteParams = Record<string, string | string[] | undefined>;
export type Href = string | { readonly pathname: string; readonly params?: Record<string, string | number | boolean | undefined> };

export interface RouteState {
  readonly pathname: string;
  readonly params: Record<string, string>;
  readonly index: number;
}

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

function readWindowRoute(): RouteState {
  if (typeof window === "undefined") return { pathname: "/", params: {}, index: 0 };
  const parsed = parseLocation(window.location.pathname, window.location.search);
  const rawIdx = (window.history.state as { __commaIdx?: unknown } | null)?.__commaIdx;
  const index = typeof rawIdx === "number" && Number.isFinite(rawIdx) ? rawIdx : 0;
  return { ...parsed, index };
}

let current: RouteState = readWindowRoute();
let browserIndex = current.index;
const entries: string[] = [];
entries[current.index] = readWindowUrl();
let pendingBackSteps = 0;
let backScheduled = false;
const listeners = new Set<() => void>();

function notify(next: RouteState): void {
  if (sameRoute(current, next)) return;
  current = next;
  for (const listener of listeners) listener();
}

function onPopstate(): void {
  const next = readWindowRoute();
  browserIndex = next.index;
  entries[next.index] = readWindowUrl();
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

function getSnapshot(): RouteState {
  return current;
}

function flushPendingBack(): void {
  backScheduled = false;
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
  if (pendingBackSteps > 0) {
    // Supersede an unsent back() in the same tick so its async popstate never clobbers this route.
    pendingBackSteps = 0;
    entries.length = browserIndex + 1;
    entries[browserIndex] = url;
    if (typeof window !== "undefined") {
      window.history.replaceState({ __commaIdx: browserIndex }, "", url);
    }
    notify({ ...parseUrl(url), index: browserIndex });
    return;
  }
  const nextIdx = browserIndex + 1;
  browserIndex = nextIdx;
  entries.length = nextIdx;
  entries[nextIdx] = url;
  if (typeof window !== "undefined") {
    window.history.pushState({ __commaIdx: nextIdx }, "", url);
  }
  notify({ ...parseUrl(url), index: nextIdx });
}

function replace(href: Href): void {
  const url = formatHref(href);
  pendingBackSteps = 0;
  entries[browserIndex] = url;
  if (typeof window !== "undefined") {
    window.history.replaceState({ __commaIdx: browserIndex }, "", url);
  }
  notify({ ...parseUrl(url), index: browserIndex });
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
  const targetUrl = entries[targetIdx];
  if (targetUrl !== undefined) {
    notify({ ...parseUrl(targetUrl), index: targetIdx });
  } else {
    notify({ ...current, index: targetIdx });
  }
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
  dismissAll: () => replace("/"),
  canGoBack,
};

export function usePathname(): string {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot).pathname;
}

export function useGlobalSearchParams<T extends RouteParams = Record<string, string>>(): T {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot).params as T;
}

export function useLocalSearchParams<T extends RouteParams = Record<string, string>>(): T {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot).params as T;
}
