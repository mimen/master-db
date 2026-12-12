import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import { cachedChromium } from "./chromium";
import { readFixtureRunnerConfig } from "./fixture-workers";

const { basePort: PORT, reuseServer: REUSE_SERVER, prebuilt: PREBUILT, workers: WORKERS } = readFixtureRunnerConfig();
const BASE_URL = `http://127.0.0.1:${PORT}`;
const configDirectory = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  testDir: join(configDirectory, "fixture"),
  workers: WORKERS,
  retries: 0,
  timeout: 45_000,
  reporter: "line",
  outputDir: join(tmpdir(), "imsg-fixture-playwright-results"),
  projects: [
    {
      name: "ratchet",
      testMatch: "ratchet.playwright.ts",
      // Sharded across separate single-worker runners in CI; stay serial when a caller sets IMSG_FIXTURE_WORKERS > 1 locally.
      fullyParallel: WORKERS === 1,
    },
    {
      name: "fixture",
      testMatch: "*.playwright.ts",
      testIgnore: "ratchet.playwright.ts",
      fullyParallel: true,
    },
  ],
  // Single-worker runs share one webServer; multi-worker runs spawn one isolated server per worker in fixtures/desk.ts.
  ...(WORKERS === 1 ? {
    webServer: {
      // CI builds the bundle in its own step; IMSG_FIXTURE_PREBUILT=1 serves that build instead of building again.
      command: PREBUILT ? "bun run fixture:serve" : "bun run fixture:start",
      cwd: join(configDirectory, ".."),
      url: `${BASE_URL}/api/health`,
      // Another worktree's fixture server serves that worktree's build, so a busy port fails the run rather than testing it.
      // verify-imsg's drive.sh opts in for the instance its launch.sh started.
      reuseExistingServer: REUSE_SERVER,
      timeout: 120_000,
      env: { ...process.env, IMSG_FIXTURE_PORT: String(PORT) },
    },
  } : {}),
  use: {
    baseURL: BASE_URL,
    browserName: "chromium",
    headless: true,
    launchOptions: { executablePath: cachedChromium() },
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
    reducedMotion: "reduce",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
});
