import type { DesktopShellWindow } from "./desktop-shell";

const ALLOWED = /^(?:https?|mailto|tel):/i;

/** Only web, mail, and telephone links may open outside the app. */
export function isAllowedExternalUrl(raw: string): boolean {
  try {
    return ALLOWED.test(new URL(raw.trim()).protocol);
  } catch {
    return false;
  }
}

/**
 * Validate scheme, route through Tauri's opener plugin when present (letting
 * shell refusals reject instead of falling back to `window.open`), and fall
 * back to `openURL` only outside the Tauri shell.
 */
export async function openExternalUrlWith(
  url: string,
  openURL: (target: string) => Promise<unknown>,
  win: DesktopShellWindow | undefined = typeof window === "undefined" ? undefined : (window as Window & DesktopShellWindow),
): Promise<void> {
  const s = url.trim();
  if (!isAllowedExternalUrl(s)) throw new Error("Blocked URL");
  const invoke = win?.__TAURI__?.core?.invoke;
  await (invoke ? invoke<null>("plugin:opener|open_url", { url: s }) : openURL(s));
}
