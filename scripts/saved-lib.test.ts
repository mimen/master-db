import { describe, expect, test } from "vitest";

import { extractInstagramPage } from "./saved-instagram";
import { takeUntilKnown } from "./saved-lib";
import { parseResults } from "./saved-triage";
import { parseFromFileArg } from "./saved-x";

describe("takeUntilKnown", () => {
  const id = (s: string) => s;

  test("stops at the first stored id and drops it and everything older", () => {
    expect(takeUntilKnown(["n3", "n2", "old1", "n1"], id, new Set(["old1"]))).toEqual({ fresh: ["n3", "n2"], done: true });
  });

  test("a page with nothing stored keeps paging", () => {
    expect(takeUntilKnown(["a", "b"], id, new Set())).toEqual({ fresh: ["a", "b"], done: false });
  });

  test("a stored newest post means nothing to import", () => {
    expect(takeUntilKnown(["a", "b"], id, new Set(["a"]))).toEqual({ fresh: [], done: true });
  });
});

describe("parseResults", () => {
  const batch = [
    { platform: "x" as const, platform_id: "1", url: "u", links: [], collections: [] },
    { platform: "instagram" as const, platform_id: "C", url: "u", links: [], collections: [] },
  ];

  test("keeps valid rows, takes the platform from the batch, and drops unknown ids and bad suggestions", () => {
    const text = `Here you go:\n[{"platform_id":"1","summary":"A tool","tags":["AI Agents"," x "],"suggestion":"try this tool"},
      {"platform_id":"C","summary":"Meme","tags":[],"suggestion":"archive"},
      {"platform_id":"zzz","summary":"?","tags":[],"suggestion":"drop"}]`;
    expect(parseResults(text, batch)).toEqual([
      { platform: "x", platform_id: "1", summary: "A tool", tags: ["ai agents", "x"], suggestion: "try this tool" },
    ]);
  });

  test("drops non-string, whitespace-only, or null rows without throwing (L-15)", () => {
    const text = `[null, {"platform_id":"1","summary":123,"tags":[],"suggestion":"drop"}, {"platform_id":"C","summary":"   ","tags":[],"suggestion":"drop"}]`;
    expect(parseResults(text, batch)).toEqual([]);
  });

  test("strips empty tags, deduplicates case-insensitively, and caps at four unique tags", () => {
    const text = `[{"platform_id":"1","summary":"Tool","tags":["  ","AI","ai","","Tools","music","dj","extra"],"suggestion":"try this tool"}]`;
    expect(parseResults(text, batch)).toEqual([
      { platform: "x", platform_id: "1", summary: "Tool", tags: ["ai", "tools", "music", "dj"], suggestion: "try this tool" },
    ]);
  });
});

describe("extractInstagramPage", () => {
  test("drops null items and entries without a media code", () => {
    const seen = new Set<string>();
    const out = extractInstagramPage(
      { items: [null, {}, { media: null }, { media: {} }, { media: { code: "ABC" } }], more_available: true, next_max_id: "cur1" },
      seen,
    );
    expect(out.batch.map((m) => m.code)).toEqual(["ABC"]);
    expect(out.nextMaxId).toBe("cur1");
    expect(seen.has("cur1")).toBe(true);
  });

  test("stops paging when more_available is false, next_max_id is empty, or cursor repeats", () => {
    const seen = new Set<string>(["cur1"]);
    expect(extractInstagramPage({ items: [], more_available: true, next_max_id: "cur1" }, seen).nextMaxId).toBeNull();
    expect(extractInstagramPage({ items: [], more_available: true, next_max_id: "" }, seen).nextMaxId).toBeNull();
    expect(extractInstagramPage({ items: [], more_available: false, next_max_id: "cur2" }, seen).nextMaxId).toBeNull();
    expect(extractInstagramPage(undefined, seen)).toEqual({ batch: [], nextMaxId: null });
  });
});

describe("parseFromFileArg", () => {
  test("returns undefined when absent and the path when provided", () => {
    expect(parseFromFileArg(["--max", "50"])).toBeUndefined();
    expect(parseFromFileArg(["--from-file", "bookmarks.json"])).toBe("bookmarks.json");
  });

  test("throws when --from-file has no value or is followed by another flag", () => {
    expect(() => parseFromFileArg(["--from-file"])).toThrow("--from-file requires a file path");
    expect(() => parseFromFileArg(["--from-file", "--max", "10"])).toThrow("--from-file requires a file path");
  });
});
