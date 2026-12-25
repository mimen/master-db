import { describe, expect, test } from "bun:test";

import type { DesktopShellWindow } from "./desktop-shell";
import { isAllowedExternalUrl, openExternalUrlWith } from "./external-link-policy";

describe("isAllowedExternalUrl", () => {
  test("allows http, https, mailto, and tel URLs", () => {
    expect(isAllowedExternalUrl("https://example.com/path?a=1")).toBe(true);
    expect(isAllowedExternalUrl("  HTTP://EXAMPLE.COM ")).toBe(true);
    expect(isAllowedExternalUrl("mailto:test@example.com")).toBe(true);
    expect(isAllowedExternalUrl("tel:+15551234567")).toBe(true);
  });

  test("rejects dangerous and non-URL schemes", () => {
    expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedExternalUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isAllowedExternalUrl("ssh://evil.example")).toBe(false);
    expect(isAllowedExternalUrl("//evil.example/path")).toBe(false);
    expect(isAllowedExternalUrl("not a url")).toBe(false);
  });
});

describe("openExternalUrlWith", () => {
  test("blocks disallowed schemes before touching the shell or Linking", async () => {
    let called = 0;
    const win: DesktopShellWindow = {
      __TAURI__: {
        core: { invoke: async () => { called++; return null as never; } },
        event: { listen: async () => () => undefined },
        window: { getCurrentWindow: () => ({ close: async () => undefined }) },
      },
    };
    await expect(openExternalUrlWith("javascript:alert(1)", async () => { called++; }, win)).rejects.toThrow("Blocked URL");
    expect(called).toBe(0);
  });

  test("does not fall back to Linking when the Tauri opener refuses a URL", async () => {
    const openedByLinking: string[] = [];
    const win: DesktopShellWindow = {
      __TAURI__: {
        core: { invoke: async () => { throw new Error("scope denied"); } },
        event: { listen: async () => () => undefined },
        window: { getCurrentWindow: () => ({ close: async () => undefined }) },
      },
    };
    await expect(
      openExternalUrlWith("https://example.com", async (u) => { openedByLinking.push(u); }, win),
    ).rejects.toThrow("scope denied");
    expect(openedByLinking).toEqual([]);
  });

  test("opens via shell when available and via Linking outside Tauri", async () => {
    const shellUrls: string[] = [];
    const win: DesktopShellWindow = {
      __TAURI__: {
        core: {
          invoke: async (_cmd, args) => {
            if (args?.url) shellUrls.push(args.url);
            return null as never;
          },
        },
        event: { listen: async () => () => undefined },
        window: { getCurrentWindow: () => ({ close: async () => undefined }) },
      },
    };
    const linked: string[] = [];
    await openExternalUrlWith("  https://example.com/a ", async (u) => { linked.push(u); }, win);
    expect(shellUrls).toEqual(["https://example.com/a"]);
    expect(linked).toEqual([]);

    await openExternalUrlWith("https://example.com/b", async (u) => { linked.push(u); }, {});
    expect(linked).toEqual(["https://example.com/b"]);
  });
});
