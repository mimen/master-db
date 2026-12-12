import { accessSync, constants, existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

interface CachedChromium {
  readonly executablePath: string;
  readonly revision: number;
}

export function playwrightCacheRoot(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  const override = env.PLAYWRIGHT_BROWSERS_PATH?.trim();
  if (override && override !== "0") return override;
  if (platform === "darwin") return join(home, "Library", "Caches", "ms-playwright");
  const xdgCache = env.XDG_CACHE_HOME?.trim();
  return join(xdgCache || join(home, ".cache"), "ms-playwright");
}

function candidates(directory: string): readonly string[] {
  return [
    join(directory, "chrome-headless-shell-linux64", "chrome-headless-shell"),
    join(directory, "chrome-headless-shell-linux-arm64", "chrome-headless-shell"),
    join(directory, "chrome-linux", "headless_shell"),
    join(directory, "chrome-linux", "chrome"),
    join(directory, "chrome-linux64", "chrome"),
    join(directory, "chrome-mac", "headless_shell"),
    join(directory, "chrome-mac-arm64", "headless_shell"),
    join(directory, "chrome-headless-shell-mac-arm64", "chrome-headless-shell"),
    join(directory, "chrome-headless-shell-mac-x64", "chrome-headless-shell"),
    join(directory, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
    join(directory, "chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"),
    join(directory, "chrome-mac", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
    join(directory, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
  ];
}

function executable(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findCachedChromium(cacheRoot: string): string {
  if (!existsSync(cacheRoot)) throw new Error(`Playwright browser cache not found at ${cacheRoot}`);
  const builds = readdirSync(cacheRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry): CachedChromium[] => {
      const match = entry.name.match(/^(?:chromium|chromium_headless_shell)-(\d+)$/);
      if (!match) return [];
      const revision = Number.parseInt(match[1], 10);
      return candidates(join(cacheRoot, entry.name))
        .filter(executable)
        .map((executablePath) => ({ executablePath, revision }));
    })
    .sort((left, right) => right.revision - left.revision);
  const newest = builds[0];
  if (!newest) throw new Error(`No executable cached Chromium build found under ${cacheRoot}`);
  return newest.executablePath;
}

export function cachedChromium(): string {
  return findCachedChromium(playwrightCacheRoot());
}
