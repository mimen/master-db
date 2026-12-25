import { describe, expect, test } from "bun:test";

import { formatHref, normalizePathname, parseLocation, router } from "./store.web";

describe("web-router store", () => {
  test("normalizes tab group prefixes and trailing slashes", () => {
    expect(normalizePathname("/")).toBe("/");
    expect(normalizePathname("/(tabs)")).toBe("/");
    expect(normalizePathname("/(tabs)/index")).toBe("/");
    expect(normalizePathname("/(tabs)/mail/")).toBe("/mail");
    expect(normalizePathname("/c/abc123/")).toBe("/c/abc123");
  });

  test("interpolates dynamic path params and preserves remaining query params", () => {
    expect(
      formatHref({
        pathname: "/c/[conversationId]",
        params: { conversationId: "fx+123", targetGuid: "msg-1", targetDate: "1000" },
      }),
    ).toBe("/c/fx%2B123?targetGuid=msg-1&targetDate=1000");

    expect(formatHref({ pathname: "/person", params: { address: "+16195550101", name: "Alex" } }))
      .toBe("/person?address=%2B16195550101&name=Alex");
  });

  test("parses dynamic route params and query parameters", () => {
    expect(parseLocation("/c/fx%2B123", "?targetGuid=msg-1&targetDate=1000")).toEqual({
      pathname: "/c/fx%2B123",
      params: { conversationId: "fx+123", targetGuid: "msg-1", targetDate: "1000" },
    });
    expect(parseLocation("/chat/iMessage%3B-%3B%2B16195550101", "")).toEqual({
      pathname: "/chat/iMessage%3B-%3B%2B16195550101",
      params: { guid: "iMessage;-;+16195550101" },
    });
  });

  test("replace() in the same tick cancels a pending back() navigation", async () => {
    const goCalls: number[] = [];
    const replaced: string[] = [];
    const pushed: string[] = [];
    const prevWindow = globalThis.window;
    (globalThis as unknown as { window: unknown }).window = {
      location: { pathname: "/", search: "" },
      history: {
        state: { __commaIdx: 0 },
        pushState: (_state: unknown, _title: string, url: string) => pushed.push(url),
        replaceState: (_state: unknown, _title: string, url: string) => replaced.push(url),
        go: (delta: number) => goCalls.push(delta),
      },
      addEventListener: () => undefined,
    };
    try {
      router.replace("/c/alex");
      router.push("/forward");
      expect(router.canGoBack()).toBe(true);
      router.back();
      router.replace("/c/jordan");
      await Promise.resolve();
      expect(goCalls).toEqual([]);
      expect(pushed).toEqual(["/forward"]);
      expect(replaced).toEqual(["/c/alex", "/c/jordan"]);

      // Regression: dismissAll() unwinds history back to index 0 so canGoBack() is false.
      router.push("/c/alex");
      router.push("/chat-info?conversationId=alex");
      expect(router.canGoBack()).toBe(true);
      router.dismissAll();
      await Promise.resolve();
      expect(router.canGoBack()).toBe(false);
      expect(goCalls).toEqual([-3]);

      // Regression (M1-5): dismissAll() followed by replace("/") in the same tick still unwinds history.
      router.push("/c/alex");
      router.push("/chat-info?conversation=alex");
      expect(router.canGoBack()).toBe(true);
      router.dismissAll();
      router.replace("/");
      await Promise.resolve();
      expect(router.canGoBack()).toBe(false);
      expect(goCalls).toEqual([-3, -2]);
    } finally {
      (globalThis as unknown as { window: unknown }).window = prevWindow;
    }
  });
});
