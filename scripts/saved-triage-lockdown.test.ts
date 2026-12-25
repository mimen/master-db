import { describe, expect, test } from "vitest";

import { buildClaudeArgs, filterPublicLinks } from "./saved-triage";

describe("buildClaudeArgs", () => {
  test("locks Claude down to WebFetch only without user settings, MCP servers, or slash commands", () => {
    const args = buildClaudeArgs("/usr/local/bin/claude", "claude-sonnet-4-6");
    expect(args).toEqual([
      "/usr/local/bin/claude",
      "-p",
      "--model",
      "claude-sonnet-4-6",
      "--no-session-persistence",
      "--tools",
      "WebFetch",
      "--allowedTools",
      "WebFetch",
      "--permission-mode",
      "dontAsk",
      "--setting-sources",
      "",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--output-format",
      "json",
    ]);
  });
});

describe("filterPublicLinks", () => {
  test("keeps public http(s) URLs and drops loopback, IP, local, tailnet, credentialed, and non-http URLs", () => {
    expect(
      filterPublicLinks([
        "https://example.com/post",
        "http://news.ycombinator.com/item?id=1",
        "http://localhost:8080/admin",
        "http://127.0.0.1:9222/json",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]:3000/",
        "https://mac-mini.tail1234.ts.net/api/health",
        "https://printer.local/status",
        "https://user:pass@example.com/secret",
        "file:///etc/passwd",
        "not a url",
      ]),
    ).toEqual([
      "https://example.com/post",
      "http://news.ycombinator.com/item?id=1",
    ]);
  });
});
