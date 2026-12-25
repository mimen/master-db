import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { readFixtureRunnerConfig } from "../fixture-workers";
import { CHAT_GUIDS } from "../fixture/world";

const IMSG_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

interface WorkerFixture {
  readonly fixtureOrigin: string;
}

interface DeskFixture {
  readonly desk: {
    readonly chats: typeof CHAT_GUIDS;
    readonly page: Page;
    readonly request: APIRequestContext;
    receive(chatGuid: string, text: string, handle?: string): Promise<void>;
    setTyping(chatGuid: string, display: boolean): Promise<void>;
  };
}

async function assertPortAvailable(origin: string, port: number): Promise<void> {
  try {
    await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(500) });
  } catch {
    return;
  }
  throw new Error(`Port ${port} is already in use by another server; stop it or set a different IMSG_FIXTURE_PORT.`);
}

async function waitForHealth(
  origin: string,
  nonce: string,
  hasExited: () => number | null,
  getStderr: () => string,
): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const code = hasExited();
    if (code !== null) throw new Error(`fixture server exited early (${code}): ${getStderr().trim()}`);
    try {
      const response = await fetch(`${origin}/__fixture/identity`, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) {
        const body = (await response.json()) as { nonce?: string | null };
        if (body.nonce === nonce) return;
        throw new Error(`Port ${origin} answered with unexpected fixture identity nonce`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("unexpected fixture identity")) throw error;
      // Server still booting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`fixture server at ${origin} did not become healthy within 30s: ${getStderr().trim()}`);
}

export const test = base.extend<DeskFixture, WorkerFixture>({
  fixtureOrigin: [async ({ browserName: _browserName }, provide, workerInfo): Promise<void> => {
    const { basePort, workers } = readFixtureRunnerConfig();
    // The runner's own server belongs to the first worker alone, also when `--workers` starts more of them than the config
    // knows of. Every test resets its server, which would wipe the data of a test running beside it.
    if (workers === 1 && workerInfo.parallelIndex === 0) {
      await provide(`http://127.0.0.1:${basePort}`);
      return;
    }
    const port = basePort + workerInfo.parallelIndex;
    const origin = `http://127.0.0.1:${port}`;
    await assertPortAvailable(origin, port);
    const nonce = randomUUID();
    const child = spawn("bun", ["--no-env-file", "e2e/fixture/start.ts"], {
      cwd: IMSG_ROOT,
      env: { ...process.env, IMSG_FIXTURE_PORT: String(port), IMSG_FIXTURE_NONCE: nonce },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    let exitCode: number | null = null;
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    child.once("exit", (code) => { exitCode = code ?? -1; });
    try {
      await waitForHealth(origin, nonce, () => exitCode, () => stderr);
      await provide(origin);
    } finally {
      if (exitCode === null) {
        child.kill("SIGTERM");
        let killTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            new Promise<void>((resolve) => child.once("exit", () => resolve())),
            new Promise<void>((resolve) => {
              killTimer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 3_000);
            }),
          ]);
        } finally {
          if (killTimer !== undefined) clearTimeout(killTimer);
        }
      }
    }
  }, { scope: "worker" }],
  baseURL: async ({ fixtureOrigin }, provide): Promise<void> => {
    await provide(fixtureOrigin);
  },
  desk: async ({ page, request }, provide): Promise<void> => {
    await page.addInitScript(() => {
      let fullscreen = false;
      const resized = new Set<() => void>();
      const currentWindow = {
        close: async (): Promise<void> => undefined,
        isFullscreen: async (): Promise<boolean> => fullscreen,
        onResized: async (handler: () => void): Promise<() => void> => {
          resized.add(handler);
          return () => {
            resized.delete(handler);
          };
        },
      };
      const target = window as Window & {
        __fixtureHasFullscreenListener?: () => boolean;
        __fixtureSetFullscreen?: (value: boolean) => void;
        __TAURI__?: {
          core: { invoke: (command: string, args?: { url?: string }) => Promise<unknown> };
          event: { listen: () => Promise<() => void> };
          window: { getCurrentWindow: () => typeof currentWindow };
        };
      };
      Object.defineProperty(target, "__IMSG_NATIVE_SHELL__", { value: true, enumerable: true });
      target.__fixtureHasFullscreenListener = (): boolean => resized.size > 0;
      target.__fixtureSetFullscreen = (value: boolean): void => {
        fullscreen = value;
        for (const handler of resized) handler();
      };
      target.__TAURI__ = {
        core: {
          invoke: async (command: string, args?: { url?: string }): Promise<unknown> => {
            // The real shell hands a web address to the browser.
            if (command === "plugin:opener|open_url") {
              window.open(args?.url, "_blank", "noopener");
              return null;
            }
            if (command === "message_copy_key") return "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
            throw new Error(`Command ${command} not found`);
          },
        },
        event: { listen: async () => () => undefined },
        window: { getCurrentWindow: () => currentWindow },
      };
    });
    const reset = await request.post("/__fixture/reset");
    expect(reset.ok()).toBe(true);

    const miniRequests: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      const allowed = path === "/api/convex-token" || path === "/api/deploy/status" ||
        path === "/api/desktop-version" || path.startsWith("/api/desktop-release");
      if (path === "/events" || (path.startsWith("/api/") && !allowed)) miniRequests.push(path);
    });

    await provide({
      chats: CHAT_GUIDS,
      page,
      request,
      receive: async (chatGuid, text, handle): Promise<void> => {
        const response = await request.post("/__fixture/receive", {
          data: { chatGuid, text, handle },
        });
        expect(response.ok()).toBe(true);
      },
      setTyping: async (chatGuid, display): Promise<void> => {
        const response = await request.post("/__fixture/typing", {
          data: { chatGuid, display },
        });
        expect(response.ok()).toBe(true);
      },
    });
    // Not "wait": when a test ends while a route still holds a request, any other handler finishing
    // during the wait empties the routes, Playwright continues the held request itself, and the held
    // handler's own continue() then fails as already handled. Playwright never marks that invocation
    // done, so "wait" never returned and the test hit its timeout in teardown (PR #78, twice).
    // "ignoreErrors" lets Playwright release held requests now and drops the late handlers' errors.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    expect(miniRequests, "the client uses only allowed Mini endpoints").toEqual([]);
  },
});

export { expect };

/** Opens a Messages view from the view menu. An option's text is its glyph, label, count, then the open view's chevron. */
export async function openView(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: /^View, / }).click();
  await page.getByRole("option").filter({ hasText: new RegExp(`${name}(\\d+|999\\+)?\\W?$`) }).click();
  // The menu closes over the list; a pointer left there hovers a row.
  await page.mouse.move(0, 0);
}

/** Opens Today's folded groups and New since, for a test that reaches for a row anywhere in the day's queue. */
export async function unfoldToday(page: Page): Promise<void> {
  await expect(page.getByTestId("today-progress")).toBeVisible();
  await settledCount(page.getByTestId("today-fold"));
  const closed = page.locator('[data-testid="today-fold"][aria-expanded="false"]').filter({ hasNotText: /Below the line|Settled today/ });
  while (await closed.count()) {
    const fold = closed.first();
    const heading = (await fold.getByRole("heading").textContent())?.trim();
    await fold.click();
    if (heading) {
      const opened = page.getByTestId("today-fold").filter({
        has: page.getByRole("heading", { name: heading, exact: true }),
      });
      await expect(opened).toHaveAttribute("aria-expanded", "true");
    }
  }
}

/** The open view's count, read off its heading. */
export async function viewCount(page: Page, name: string): Promise<number> {
  const label = await page.locator(`[aria-label^="${name}, "]`).first().getAttribute("aria-label");
  return Number(label?.slice(name.length + 2));
}

/** The list renders rows in batches; a count taken mid-batch is not the list's size. */
export async function settledCount(locator: Locator): Promise<number> {
  let count = -1;
  await expect.poll(async () => {
    const previous = count;
    count = await locator.count();
    return count === previous;
  }, { intervals: [100] }).toBe(true);
  return count;
}
