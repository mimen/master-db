import type { TodayBuild, TodayClaim, TodayPort } from "./build";

export type PendingBuild = { day: string; attempt: number };

const BUILD_TIMEOUT_MS = 7 * 60_000;
const BASE_RETRY_MS = 1_000;
const MAX_RETRY_MS = 60_000;

/**
 * Builds the Today queue whenever Convex shows a requested run. One build at a time, beside the outbox
 * executor rather than inside it, so a minute-long build never holds up a send. A request seen
 * mid-build is read again once the build ends; the claim fences out anything stale. After an accepted
 * build that grew its session past the threshold, the session is compacted before the next job; a new
 * request or stop aborts that, so a pressed Update never waits on it.
 */
export function startTodayWorker(deps: {
  subscribe: (receive: (pending: PendingBuild | null) => void) => () => void;
  port: Pick<TodayPort, "post">;
  /** Aborted when the deadline abandons the attempt or the worker stops; an aborted build writes nothing. */
  build: (claim: TodayClaim, signal: AbortSignal) => Promise<TodayBuild>;
  log?: (line: string) => void;
  /** Under Convex's 8-minute building expiry, so a Regenerate after it is claimed instead of waiting on a stuck build. */
  buildTimeoutMs?: number;
  /** Initial backoff before retrying a transient claim or finish failure. */
  retryDelayMs?: number;
}): { stop(): void; idle(): Promise<void> } {
  const log = deps.log ?? ((line: string) => console.log(line));
  const buildTimeoutMs = deps.buildTimeoutMs ?? BUILD_TIMEOUT_MS;
  const baseRetryMs = deps.retryDelayMs ?? BASE_RETRY_MS;
  let latest: PendingBuild | null = null;
  let inFlight: Promise<void> | null = null;
  let stopped = false;
  let current: AbortController | null = null;
  let compaction: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  let claimKey = "";
  let claimId = "";
  let pendingFinish: {
    day: string;
    attempt: number;
    mode: TodayClaim["mode"];
    result: TodayBuild;
    aborted: boolean;
  } | null = null;

  async function compact(run: NonNullable<TodayBuild["compact"]>): Promise<void> {
    const controller = new AbortController();
    compaction = controller;
    if (latest || stopped) controller.abort();
    try {
      await run(controller.signal);
    } catch (error) {
      log(`today: compaction failed, ${String(error)}`);
    } finally {
      compaction = null;
    }
  }

  async function finish(pending: NonNullable<typeof pendingFinish>): Promise<void> {
    const { day, attempt, mode, result, aborted } = pending;
    const { outcome } = result;
    const accepted = await deps.port.post("todayFinish", { day, attempt, outcome });
    pendingFinish = null;
    log(`today: ${day} attempt ${attempt} ${mode} ${outcome.ok ? `built, ${outcome.queue.items.length} items` : `failed: ${outcome.error}`}`);
    if (!accepted || aborted) return;
    result.accept();
    if (result.compact) await compact(result.compact);
  }

  async function runOne({ day, attempt }: PendingBuild): Promise<void> {
    const key = `${day}:${attempt}`;
    if (claimKey !== key) {
      claimKey = key;
      claimId = crypto.randomUUID();
    }
    const claim = await deps.port.post("todayClaim", { day, attempt, claimId });
    if (!claim) {
      log(`today: ${day} attempt ${attempt} belongs to another worker`);
      return;
    }
    if (stopped) {
      await deps.port.post("todayFinish", { day, attempt, outcome: { ok: false, error: "The Today worker stopped" } })
        .catch((error) => log(`today: ${day} attempt ${attempt} stop finish failed: ${String(error)}`));
      return;
    }
    const controller = new AbortController();
    current = controller;
    let result: TodayBuild;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<TodayBuild>((resolve) => {
      timer = setTimeout(() => {
        controller.abort(new Error("The build timed out"));
        resolve({ outcome: { ok: false, error: "The build timed out" }, accept: () => undefined });
      }, buildTimeoutMs);
    });
    try {
      result = await Promise.race([deps.build({ day, attempt, ...claim }, controller.signal), deadline]);
    } catch (error) {
      result = { outcome: { ok: false, error: error instanceof Error ? error.message : String(error) }, accept: () => undefined };
    } finally {
      clearTimeout(timer);
      current = null;
    }
    pendingFinish = { day, attempt, mode: claim.mode, result, aborted: controller.signal.aborted };
    await finish(pendingFinish);
  }

  function scheduleRetry(): void {
    if (stopped || retryTimer) return;
    failures++;
    const delay = Math.min(MAX_RETRY_MS, baseRetryMs * 2 ** Math.min(failures - 1, 6));
    retryTimer = setTimeout(() => {
      retryTimer = null;
      kick();
    }, delay);
    retryTimer.unref();
  }

  function clearRetry(): void {
    if (!retryTimer) return;
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  async function drain(): Promise<void> {
    if (pendingFinish && !stopped) {
      if (latest && (latest.day !== pendingFinish.day || latest.attempt !== pendingFinish.attempt)) {
        pendingFinish = null;
      } else {
        // finish() lets go of pendingFinish once Convex has the outcome, and can still throw after that.
        const { day, attempt } = pendingFinish;
        try {
          await finish(pendingFinish);
          failures = 0;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (/\bHTTP 400\b/.test(message)) {
            log(`today: ${day} attempt ${attempt} rejected permanently: ${message}`);
            pendingFinish = null;
            failures = 0;
          } else {
            log(`today: ${day} attempt ${attempt} finish failed: ${message}`);
            scheduleRetry();
            return;
          }
        }
      }
    }
    while (latest && !stopped) {
      const job = latest;
      latest = null;
      try {
        await runOne(job);
        failures = 0;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/\bHTTP 400\b/.test(message)) {
          log(`today: ${job.day} attempt ${job.attempt} rejected permanently: ${message}`);
          if (pendingFinish?.day === job.day && pendingFinish.attempt === job.attempt) pendingFinish = null;
          failures = 0;
          continue;
        }
        log(`today: ${job.day} attempt ${job.attempt} failed: ${message}`);
        if (!pendingFinish && !latest) latest = job;
        scheduleRetry();
        return;
      }
    }
  }

  function kick(): void {
    if (stopped || inFlight || (!latest && !pendingFinish)) return;
    clearRetry();
    inFlight = drain().finally(() => {
      inFlight = null;
      if ((latest || pendingFinish) && !stopped && !retryTimer) kick();
    });
  }

  const unsubscribe = deps.subscribe((pending) => {
    latest = pending;
    if (pending) compaction?.abort();
    if (pending && !stopped) {
      clearRetry();
      kick();
    }
  });

  return {
    stop() {
      stopped = true;
      clearRetry();
      current?.abort(new Error("The Today worker stopped"));
      compaction?.abort();
      unsubscribe();
    },
    idle: () => inFlight ?? Promise.resolve(),
  };
}
