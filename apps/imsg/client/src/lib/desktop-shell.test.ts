import { afterEach, describe, expect, test } from "bun:test";

import { AUX_PANE_WIDTH, desktopFrame } from "./desktop-frame";
import {
  installNativeMenuBridge,
  installShellReleaseBridge,
  isDesktopShell,
  readShellReleaseState,
  restartToStagedShell,
  setDesktopBadgeCount,
  SHELL_ACTIVATE_COMMAND,
  SHELL_RELEASE_STATE_COMMAND,
  SHELL_RESTART_COMMAND,
  SHELL_UPDATE_STAGED_EVENT,
  watchDesktopFullscreen,
  type DesktopShellWindow,
  messageCopyKey,
} from "./desktop-shell";
import { setKeyboardRuntime } from "./keyboard/controller";

afterEach(() => setKeyboardRuntime(null));

describe("isDesktopShell", () => {
  test("false without a window or without __TAURI__", () => {
    expect(isDesktopShell(undefined)).toBe(false);
    expect(isDesktopShell({})).toBe(false);
  });

  test("true when the Tauri global is present", () => {
    const win: DesktopShellWindow = {
      __TAURI__: {
        event: { listen: async () => () => undefined },
        window: { getCurrentWindow: () => ({ close: async () => undefined }) },
      },
    };
    expect(isDesktopShell(win)).toBe(true);
  });

  test("true when the native-shell init flag is set", () => {
    expect(isDesktopShell({ __IMSG_NATIVE_SHELL__: true })).toBe(true);
  });
});

describe("Dock badge", () => {
  test("sets the unread count and clears it at zero", async () => {
    const calls: Array<number | undefined> = [];
    const win: DesktopShellWindow = {
      __TAURI__: {
        event: { listen: async () => () => undefined },
        window: {
          getCurrentWindow: () => ({
            close: async () => undefined,
            setBadgeCount: async (count?: number) => {
              calls.push(count);
            },
          }),
        },
      },
    };
    expect(setDesktopBadgeCount(3, win)).toBe(true);
    expect(setDesktopBadgeCount(0, win)).toBe(true);
    expect(calls).toEqual([3, undefined]);
  });

  test("defers to the browser badge outside Tauri", () => {
    expect(setDesktopBadgeCount(3, {})).toBe(false);
  });
});

describe("desktopFrame", () => {
  const theme = {
    background: "#ffffff",
    divider: "#E5E5EA",
  };

  test("wide split is flush with 1px pane dividers and a 352px sidebar", () => {
    const frame = desktopFrame(theme);
    expect(frame.split.padding).toBeUndefined();
    expect(frame.split.gap).toBeUndefined();
    expect(frame.split.backgroundColor).toBe(theme.background);
    expect(frame.pane.borderRadius).toBeUndefined();
    expect(frame.listPane.borderRightWidth).toBe(1);
    expect(frame.listPane.width).toBe(352);
    expect(frame.auxPane.borderLeftWidth).toBe(1);
    expect(frame.auxPane.width).toBe(AUX_PANE_WIDTH);
  });

  test("list pane width is caller-supplied", () => {
    const frame = desktopFrame(theme, 440);
    expect(frame.listPane.width).toBe(440);
    expect(frame.listPane.flexBasis).toBe(440);
  });
});

describe("native titlebar inset", () => {
  test("tracks AppKit fullscreen state and removes its listener", async () => {
    let fullscreen = false;
    let resize: (() => void) | undefined;
    let listening = true;
    const states: boolean[] = [];
    const win: DesktopShellWindow = {
      __TAURI__: {
        event: { listen: async () => () => undefined },
        window: {
          getCurrentWindow: () => ({
            close: async () => undefined,
            isFullscreen: async () => fullscreen,
            onResized: async (handler) => {
              resize = handler;
              return () => {
                listening = false;
              };
            },
          }),
        },
      },
    };

    const unwatch = watchDesktopFullscreen((state) => states.push(state), win);
    await Promise.resolve();
    await Promise.resolve();
    expect(states).toEqual([false]);

    fullscreen = true;
    resize?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(states).toEqual([false, true]);

    unwatch();
    expect(listening).toBe(false);
  });
});

describe("shell release bridge", () => {
  const runningSha = "1111111111111111111111111111111111111111";
  const stagedSha = "2222222222222222222222222222222222222222";

  test("reads local shell identity and requests explicit staged restart", async () => {
    const commands: Array<{ command: string; args?: Readonly<Record<string, string>> }> = [];
    const win: DesktopShellWindow = {
      __TAURI__: {
        core: {
          invoke: async <Result,>(command: string, args?: Readonly<Record<string, string>>): Promise<Result> => {
            commands.push({ command, args });
            return (command === SHELL_RELEASE_STATE_COMMAND
              ? { runningSha, stagedSha }
              : null) as Result;
          },
        },
        event: { listen: async () => () => undefined },
        window: { getCurrentWindow: () => ({ close: async () => undefined }) },
      },
    };

    expect(await readShellReleaseState(win)).toEqual({ runningSha, stagedSha });
    expect(await restartToStagedShell(win)).toBe(true);
    expect(await restartToStagedShell(win, stagedSha)).toBe(true);
    expect(commands).toEqual([
      { command: SHELL_RELEASE_STATE_COMMAND, args: undefined },
      { command: SHELL_RESTART_COMMAND, args: undefined },
      { command: SHELL_ACTIVATE_COMMAND, args: { expectedSourceSha: stagedSha } },
    ]);
  });

  test("publishes staged-state events and cleans up its listener", async () => {
    let handler: ((event: { payload: Record<string, string | null> }) => void) | undefined;
    let unlistened = false;
    const states: Array<{ runningSha: string | null; stagedSha: string | null }> = [];
    const win: DesktopShellWindow = {
      __TAURI__: {
        core: {
          invoke: async <Result,>(): Promise<Result> => ({ runningSha, stagedSha: null }) as Result,
        },
        event: {
          listen: async (event, fn) => {
            expect(event).toBe(SHELL_UPDATE_STAGED_EVENT);
            handler = fn as (event: { payload: Record<string, string | null> }) => void;
            return () => { unlistened = true; };
          },
        },
        window: { getCurrentWindow: () => ({ close: async () => undefined }) },
      },
    };

    const uninstall = installShellReleaseBridge((state) => states.push(state), win);
    await Promise.resolve();
    await Promise.resolve();
    handler?.({ payload: { runningSha, stagedSha } });
    expect(states).toEqual([
      { runningSha, stagedSha: null },
      { runningSha, stagedSha },
    ]);
    uninstall();
    expect(unlistened).toBe(true);
  });
});

describe("native menu bridge", () => {
  test("dispatches a CommandId payload through runCommand", async () => {
    let heard = "";
    setKeyboardRuntime({
      openPalette: () => {
        heard = "palette.open";
      },
      openNewMessage: () => undefined,
      openHelp: () => undefined,
      moveSelection: () => undefined,
      activateSelection: () => undefined,
      findInConversation: () => undefined,
      settleSelected: () => undefined,
      markUnreadSelected: () => undefined,
      deferSelected: () => undefined,
      toggleDetails: () => undefined,
      openAgent: () => undefined,
      focusListSearch: () => undefined,
      undoLast: () => undefined,
      escape: () => undefined,
      closePanel: () => false,
    });

    let handler: ((event: { payload: string }) => void) | undefined;
    const win: DesktopShellWindow = {
      __TAURI__: {
        event: {
          listen: async (_event, fn) => {
            handler = fn;
            return () => undefined;
          },
        },
        window: { getCurrentWindow: () => ({ close: async () => undefined }) },
      },
    };
    const uninstall = installNativeMenuBridge(win);
    await Promise.resolve();
    handler?.({ payload: "palette.open" });
    expect(heard).toBe("palette.open");
    uninstall();
  });

  test("navigation.close falls through to the window when the panel ladder is empty", async () => {
    let closed = false;
    setKeyboardRuntime({
      openPalette: () => undefined,
      openNewMessage: () => undefined,
      openHelp: () => undefined,
      moveSelection: () => undefined,
      activateSelection: () => undefined,
      findInConversation: () => undefined,
      settleSelected: () => undefined,
      markUnreadSelected: () => undefined,
      deferSelected: () => undefined,
      toggleDetails: () => undefined,
      openAgent: () => undefined,
      focusListSearch: () => undefined,
      undoLast: () => undefined,
      escape: () => undefined,
      closePanel: () => false,
    });
    let handler: ((event: { payload: string }) => void) | undefined;
    const win: DesktopShellWindow = {
      __TAURI__: {
        event: {
          listen: async (_event, fn) => {
            handler = fn;
            return () => undefined;
          },
        },
        window: {
          getCurrentWindow: () => ({
            close: async () => {
              closed = true;
            },
          }),
        },
      },
    };
    installNativeMenuBridge(win);
    await Promise.resolve();
    handler?.({ payload: "navigation.close" });
    expect(closed).toBe(true);
  });
});

test("the shell grants the remote page only the opener command it invokes, open_url, and only for web, mail and phone links", async () => {
  const capability = await Bun.file(new URL("../../../desktop/src-tauri/capabilities/default.json", import.meta.url)).json() as { permissions: string[] };
  expect(capability.permissions.filter((permission) => permission.startsWith("opener:")).sort()).toEqual(["opener:allow-default-urls", "opener:allow-open-url"]);
});

describe("the key for the device copy", () => {
  const shell = (invoke: (command: string) => Promise<unknown>) => ({ __TAURI__: { core: { invoke } } }) as unknown as DesktopShellWindow;
  const key = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i)));

  test("comes from the shell", async () => {
    const asked: string[] = [];
    const got = await messageCopyKey(shell(async (command) => { asked.push(command); return key; }));
    expect(asked).toEqual(["message_copy_key"]);
    expect([...got!]).toEqual(Array.from({ length: 32 }, (_, i) => i));
  });

  test("is absent in a browser, under an older shell, with a locked keychain, a wrong answer, or no answer at all", async () => {
    expect(await messageCopyKey(undefined)).toBeNull();
    expect(await messageCopyKey(shell(async () => { throw new Error("command message_copy_key not found"); }))).toBeNull();
    expect(await messageCopyKey(shell(async () => { throw new Error("the keychain is locked"); }))).toBeNull();
    expect(await messageCopyKey(shell(async () => btoa("short")))).toBeNull();
    expect(await messageCopyKey(shell(() => new Promise(() => {})), 20)).toBeNull();
  });
});
