import { describe, expect, test } from "bun:test";

import { formatHref, normalizePathname, parseLocation } from "./store.web";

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
});
