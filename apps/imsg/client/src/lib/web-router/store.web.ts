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

function readWindowRoute(): RouteState {
  if (typeof window === "undefined") return { pathname: "/", params: {}, index: 0 };
  const parsed = parseLocation(window.location.pathname, window.location.search);
  const rawIdx = (window.history.state as { __commaIdx?: unknown } | null)?.__commaIdx;
  const index = typeof rawIdx === "number" && Number.isFinite(rawIdx) ? rawIdx : 0;
  return { ...parsed, index };
}

let current: RouteState = readWindowRoute();
const listeners = new Set<() => void>();

function emit(): void {
  current = readWindowRoute();
  for (const listener of listeners) listener();
}

let popstateBound = false;
function ensurePopstate(): void {
  if (popstateBound || typeof window === "undefined") return;
  popstateBound = true;
  window.addEventListener("popstate", emit);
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

function push(href: Href): void {
  const url = formatHref(href);
  if (typeof window !== "undefined") {
    const nextIdx = current.index + 1;
    window.history.pushState({ __commaIdx: nextIdx }, "", url);
  }
  emit();
}

function replace(href: Href): void {
  const url = formatHref(href);
  if (typeof window !== "undefined") {
    window.history.replaceState({ __commaIdx: current.index }, "", url);
  }
  emit();
}

function canGoBack(): boolean {
  return current.index > 0;
}

function back(): void {
  if (typeof window !== "undefined" && canGoBack()) {
    window.history.back();
    return;
  }
  replace("/");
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
