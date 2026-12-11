import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findCachedChromium, playwrightCacheRoot } from "./chromium";

const createdDirs: string[] = [];

afterEach(() => {
  while (createdDirs.length > 0) {
    rmSync(createdDirs.pop()!, { recursive: true, force: true });
  }
});

function makeExecutable(root: string, relativePath: string): string {
  const fullPath = join(root, relativePath);
  mkdirSync(join(fullPath, ".."), { recursive: true });
  writeFileSync(fullPath, "#!/bin/sh\nexit 0\n");
  chmodSync(fullPath, 0o755);
  return fullPath;
}

describe("playwrightCacheRoot", () => {
  test("uses Library/Caches on darwin", () => {
    expect(playwrightCacheRoot("darwin", {}, "/Users/tester")).toBe("/Users/tester/Library/Caches/ms-playwright");
  });

  test("uses XDG_CACHE_HOME or ~/.cache on linux", () => {
    expect(playwrightCacheRoot("linux", {}, "/home/runner")).toBe("/home/runner/.cache/ms-playwright");
    expect(playwrightCacheRoot("linux", { XDG_CACHE_HOME: "/tmp/xdg" }, "/home/runner")).toBe("/tmp/xdg/ms-playwright");
  });

  test("honors PLAYWRIGHT_BROWSERS_PATH when set and ignores 0", () => {
    expect(playwrightCacheRoot("linux", { PLAYWRIGHT_BROWSERS_PATH: "/opt/pw" }, "/home/runner")).toBe("/opt/pw");
    expect(playwrightCacheRoot("linux", { PLAYWRIGHT_BROWSERS_PATH: "0" }, "/home/runner")).toBe("/home/runner/.cache/ms-playwright");
  });
});

describe("findCachedChromium", () => {
  test("finds Linux headless shell and picks newest revision", () => {
    const root = mkdtempSync(join(tmpdir(), "pw-cache-"));
    createdDirs.push(root);
    makeExecutable(root, "chromium_headless_shell-1100/chrome-headless-shell-linux64/chrome-headless-shell");
    const newest = makeExecutable(root, "chromium_headless_shell-1228/chrome-headless-shell-linux64/chrome-headless-shell");

    expect(findCachedChromium(root)).toBe(newest);
  });

  test("finds macOS arm64 headless shell", () => {
    const root = mkdtempSync(join(tmpdir(), "pw-cache-"));
    createdDirs.push(root);
    const macBin = makeExecutable(root, "chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell");

    expect(findCachedChromium(root)).toBe(macBin);
  });

  test("throws when cache directory is missing or has no executable", () => {
    expect(() => findCachedChromium("/nonexistent/ms-playwright-cache")).toThrow("Playwright browser cache not found");
    const empty = mkdtempSync(join(tmpdir(), "pw-cache-empty-"));
    createdDirs.push(empty);
    expect(() => findCachedChromium(empty)).toThrow("No executable cached Chromium build found");
  });
});
