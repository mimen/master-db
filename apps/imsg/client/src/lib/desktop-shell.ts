import {
  parseShellReleaseState,
  type ShellReleaseState,
} from "@shared/release-identity";

import { runCommand } from "./keyboard/controller";
import { traceTriage } from "./triage-trace";
import { isCommandId } from "./keyboard/registry";
import type { CommandId } from "./keyboard/types";

/** Vertical space occupied by AppKit's overlay titlebar outside fullscreen. */
export const NATIVE_TITLEBAR_INSET = 30;

type TauriListenUnlisten = () => void;
type TauriEventPayload = string | Record<string, string | null | undefined>;

type TauriGlobal = {
  core?: {
    invoke: <Result>(command: string, args?: Readonly<Record<string, string>>) => Promise<Result>;
  };
  event: {
    listen: (
      event: string,
      handler: (event: { payload: TauriEventPayload }) => void,
    ) => Promise<TauriListenUnlisten>;
  };
  window: {
    getCurrentWindow: () => {
      close: () => Promise<void>;
      isFullscreen?: () => Promise<boolean>;
      onResized?: (handler: () => void) => Promise<TauriListenUnlisten>;
      setBadgeCount?: (count?: number) => Promise<void>;
    };
  };
};

export type DesktopShellWindow = {
  __TAURI__?: TauriGlobal;
  __IMSG_NATIVE_SHELL__?: boolean;
};

function defaultWindow(): DesktopShellWindow | undefined {
  if (typeof globalThis.window === "undefined") return undefined;
  return globalThis.window as Window & DesktopShellWindow;
}

/** True when the page is running inside the Tauri desktop shell. */
export function isDesktopShell(win: DesktopShellWindow | undefined = defaultWindow()): boolean {
  return win !== undefined && (win.__TAURI__ !== undefined || win.__IMSG_NATIVE_SHELL__ === true);
}

function tauriGlobal(win: DesktopShellWindow | undefined = defaultWindow()): TauriGlobal | null {
  return win?.__TAURI__ ?? null;
}

function closeDesktopWindow(win: DesktopShellWindow | undefined = defaultWindow()): void {
  const tauri = tauriGlobal(win);
  if (!tauri) return;
  void tauri.window.getCurrentWindow().close();
}

/**
 * Tauri's WebView drops `window.open`, so the shell must hand external URLs
 * to the OS via the opener plugin. True when the shell took the URL; false
 * means the caller should fall back to the browser path.
 */
export async function openUrlViaShell(
  url: string,
  win: DesktopShellWindow | undefined = defaultWindow(),
): Promise<boolean> {
  const invoke = tauriGlobal(win)?.core?.invoke;
  if (!invoke) return false;
  try {
    await invoke<null>("plugin:opener|open_url", { url });
    return true;
  } catch {
    return false;
  }
}

/**
 * WKWebView has no `navigator.setAppBadge`, so the shell sets the Dock badge
 * natively. False outside Tauri; 0 clears the badge.
 */
export function setDesktopBadgeCount(
  count: number,
  win: DesktopShellWindow | undefined = defaultWindow(),
): boolean {
  const currentWindow = tauriGlobal(win)?.window.getCurrentWindow();
  if (!currentWindow?.setBadgeCount) return false;
  void currentWindow.setBadgeCount(count > 0 ? count : undefined).catch(() => undefined);
  return true;
}

/**
 * Mirrors AppKit fullscreen state so web content only reserves titlebar space
 * while the overlay controls are visible. Resize is the Tauri v2 event emitted
 * by native fullscreen transitions.
 */
export function watchDesktopFullscreen(
  onChange: (fullscreen: boolean) => void,
  win: DesktopShellWindow | undefined = defaultWindow(),
): () => void {
  const currentWindow = tauriGlobal(win)?.window.getCurrentWindow();
  if (!currentWindow?.isFullscreen || !currentWindow.onResized) return () => undefined;

  let cancelled = false;
  let reading = false;
  let readAgain = false;
  let unlisten: TauriListenUnlisten | undefined;
  const refresh = (): void => {
    if (reading) {
      readAgain = true;
      return;
    }
    reading = true;
    void currentWindow.isFullscreen?.().then(
      (fullscreen) => {
        if (!cancelled) onChange(fullscreen);
      },
      () => undefined,
    ).finally(() => {
      reading = false;
      if (!cancelled && readAgain) {
        readAgain = false;
        refresh();
      }
    });
  };

  void currentWindow.onResized(refresh).then((fn) => {
    if (cancelled) fn();
    else {
      unlisten = fn;
      refresh();
    }
  });

  return () => {
    cancelled = true;
    unlisten?.();
  };
}

let desktopFullscreen = false;
const fullscreenListeners = new Set<() => void>();
let stopFullscreenWatch: (() => void) | null = null;

/** External-store subscription over AppKit fullscreen state, started on first reader and stopped on last. */
export function subscribeDesktopFullscreen(listener: () => void): () => void {
  fullscreenListeners.add(listener);
  if (stopFullscreenWatch === null) {
    stopFullscreenWatch = watchDesktopFullscreen((next) => {
      if (desktopFullscreen === next) return;
      desktopFullscreen = next;
      for (const current of fullscreenListeners) current();
    });
  }
  return () => {
    fullscreenListeners.delete(listener);
    if (fullscreenListeners.size === 0 && stopFullscreenWatch !== null) {
      stopFullscreenWatch();
      stopFullscreenWatch = null;
      desktopFullscreen = false;
    }
  };
}

export function getDesktopFullscreen(): boolean {
  return desktopFullscreen;
}

/** Client-only contract for shell staging and activation; Rust owns the mechanics. */
export const SHELL_RELEASE_STATE_COMMAND = "get_shell_release_state";
export const SHELL_ACTIVATE_COMMAND = "activate_staged_desktop_shell";
export const SHELL_RESTART_COMMAND = "restart_to_staged_shell";
export const SHELL_UPDATE_STAGED_EVENT = "comma-shell-update-staged";

export async function readShellReleaseState(
  win: DesktopShellWindow | undefined = defaultWindow(),
): Promise<ShellReleaseState | null> {
  const invoke = tauriGlobal(win)?.core?.invoke;
  if (!invoke) return null;
  try {
    const state = await invoke<Record<string, string | null | undefined>>(SHELL_RELEASE_STATE_COMMAND);
    return parseShellReleaseState(state);
  } catch {
    return null;
  }
}

export async function restartToStagedShell(
  win: DesktopShellWindow | undefined = defaultWindow(),
  expectedSourceSha?: string,
): Promise<boolean> {
  const invoke = tauriGlobal(win)?.core?.invoke;
  if (!invoke) return false;
  try {
    if (expectedSourceSha) {
      await invoke<null>(SHELL_ACTIVATE_COMMAND, { expectedSourceSha });
    } else {
      await invoke<null>(SHELL_RESTART_COMMAND);
    }
    return true;
  } catch {
    return false;
  }
}

export const MESSAGE_COPY_KEY_COMMAND = "message_copy_key";
/** The shell reads the keychain at launch, so an answer this late means it is stuck, and the app goes on without. */
const KEY_TIMEOUT_MS = 5_000;
const KEY_BYTES = 32;

/**
 * The key this Mac's copy of the messages is sealed with. The shell keeps it in the login keychain.
 * - "none": a browser, or a shell from before it kept one. Nothing here can be sealed.
 * - "failed": the keychain is locked or doesn't answer. Nothing private may be written until it does.
 * Either way the app reads from the server as before.
 */
export async function messageCopyKey(win: DesktopShellWindow | undefined = defaultWindow(), timeoutMs = KEY_TIMEOUT_MS): Promise<Uint8Array | "none" | "failed"> {
  const invoke = tauriGlobal(win)?.core?.invoke;
  if (!invoke) return "none";
  try {
    const encoded = await Promise.race([
      invoke<string>(MESSAGE_COPY_KEY_COMMAND),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("the keychain didn't answer")), timeoutMs)),
    ]);
    const key = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    if (key.length !== KEY_BYTES) throw new Error("the shell sent something that isn't a key");
    return key;
  } catch (error) {
    // Tauri rejects with a string. Never the answer itself: only why there is none.
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`[comma] no key for the device copy: ${reason}`);
    return /command \S+ not found/i.test(reason) ? "none" : "failed";
  }
}

const SHELL_RELEASE_POLL_MS = 30_000;

/**
 * Reads local shell state immediately and on a bounded poll. The laptop stager
 * is an external LaunchAgent, so it cannot emit into the running webview; the
 * optional event keeps same-process development tools instant.
 */
export function installShellReleaseBridge(
  onState: (state: ShellReleaseState) => void,
  win: DesktopShellWindow | undefined = defaultWindow(),
): () => void {
  const tauri = tauriGlobal(win);
  if (!tauri?.core) return () => undefined;

  let cancelled = false;
  let unlisten: TauriListenUnlisten | undefined;
  let inFlight = false;
  const refresh = (): void => {
    if (cancelled || inFlight) return;
    inFlight = true;
    void readShellReleaseState(win)
      .then((state) => {
        if (!cancelled && state) onState(state);
      })
      .finally(() => {
        inFlight = false;
      });
  };

  refresh();
  const timer = setInterval(refresh, SHELL_RELEASE_POLL_MS);
  void tauri.event.listen(SHELL_UPDATE_STAGED_EVENT, (event) => {
    if (cancelled || typeof event.payload === "string") return;
    const state = parseShellReleaseState(event.payload);
    if (state) onState(state);
  }).then((fn) => {
    if (cancelled) fn();
    else unlisten = fn;
  });

  return () => {
    cancelled = true;
    clearInterval(timer);
    unlisten?.();
  };
}

/**
 * Native menu accelerators emit `imsg-shortcut` with a CommandId payload.
 * No-ops outside Tauri so the PWA bundle is unaffected.
 */
export function installNativeMenuBridge(
  win: DesktopShellWindow | undefined = defaultWindow(),
): () => void {
  const tauri = tauriGlobal(win);
  if (!tauri) return () => undefined;

  let cancelled = false;
  let unlisten: TauriListenUnlisten | undefined;
  void tauri.event
    .listen("imsg-shortcut", (event) => {
      if (typeof event.payload !== "string") return;
      const id = event.payload;
      if (!isCommandId(id)) return;
      const command: CommandId = id;
      traceTriage({ kind: "menu", command });
      const handled = runCommand(command, "native-menu");
      if (command === "navigation.close" && !handled) closeDesktopWindow(win);
    })
    .then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });

  return () => {
    cancelled = true;
    unlisten?.();
  };
}
