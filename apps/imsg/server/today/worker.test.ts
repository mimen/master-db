import { describe, expect, test } from "bun:test";
import type { TodayBuild, TodayClaim, TodayOutcome, TodayPort, TodayRoutes } from "./build";
import { startTodayWorker, type PendingBuild } from "./worker";

function harness(
  claims: Record<number, number | null>,
  build: (claim: TodayClaim, signal: AbortSignal) => Promise<TodayOutcome | TodayBuild>,
  buildTimeoutMs?: number,
  opts: { finish?: (attempt: number) => boolean } = {},
) {
  let receive: (pending: PendingBuild | null) => void = () => undefined;
  const finished: TodayRoutes["todayFinish"][0][] = [];
  const claimed: number[] = [];
  const claimIds: string[] = [];
  const port: Pick<TodayPort, "post"> = {
    post: async <K extends keyof TodayRoutes>(route: K, body: TodayRoutes[K][0]) => {
      if (route === "todayClaim") {
        const { attempt, claimId } = body as TodayRoutes["todayClaim"][0];
        claimed.push(attempt);
        claimIds.push(claimId);
        const startedAt = claims[attempt] ?? null;
        return (startedAt === null ? null : { startedAt, mode: "update", basis: null }) as TodayRoutes[K][1];
      }
      const finish = body as TodayRoutes["todayFinish"][0];
      finished.push(finish);
      return (opts.finish?.(finish.attempt) ?? true) as TodayRoutes[K][1];
    },
  };
  const asBuild = async (claim: TodayClaim, signal: AbortSignal): Promise<TodayBuild> => {
    const result = await build(claim, signal);
    return "outcome" in result ? result : { outcome: result, accept: () => undefined };
  };
  const worker = startTodayWorker({ subscribe: (r) => { receive = r; return () => { receive = () => undefined; }; }, port, build: asBuild, log: () => undefined, buildTimeoutMs });
  return { worker, finished, claimed, claimIds, emit: (pending: PendingBuild | null) => receive(pending) };
}

const queue = { snapshotAt: 0, model: "m", brief: "b", groups: [], items: [], openAtSnapshot: [], readCount: 0 };

describe("startTodayWorker", () => {
  test("runs one build at a time and reads a request seen mid-build afterwards", async () => {
    let active = 0;
    let peak = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const h = harness({ 1: 10, 2: 20 }, async (claim) => {
      active++;
      peak = Math.max(peak, active);
      if (claim.attempt === 1) await gate;
      active--;
      return { ok: true, queue: { ...queue, snapshotAt: claim.startedAt } };
    });
    h.emit({ day: "d", attempt: 1 });
    await Bun.sleep(0);
    h.emit({ day: "d", attempt: 2 });
    release();
    await h.worker.idle();
    expect(peak).toBe(1);
    expect(h.claimed).toEqual([1, 2]);
    expect(new Set(h.claimIds).size).toBe(2);
    expect(h.finished.map((f) => [f.attempt, f.outcome.ok && f.outcome.queue.snapshotAt])).toEqual([[1, 10], [2, 20]]);
  });

  test("a fenced-out claim skips the build", async () => {
    let built = 0;
    const h = harness({ 1: null }, async () => { built++; return { ok: true, queue }; });
    h.emit({ day: "d", attempt: 1 });
    await h.worker.idle();
    expect(built).toBe(0);
    expect(h.finished).toEqual([]);
  });

  test("a thrown build posts a failed outcome", async () => {
    const h = harness({ 1: 5 }, async () => { throw new Error("Comma ingest todayCandidates HTTP 400"); });
    h.emit({ day: "d", attempt: 1 });
    await h.worker.idle();
    expect(h.finished).toEqual([{ day: "d", attempt: 1, outcome: { ok: false, error: "Comma ingest todayCandidates HTTP 400" } }]);
  });

  test("a build past the deadline posts failed and the next request is claimed", async () => {
    let release: () => void = () => undefined;
    const stuck = new Promise<void>((resolve) => { release = resolve; });
    const h = harness({ 1: 10, 2: 20 }, async (claim) => {
      if (claim.attempt === 1) await stuck;
      return { ok: true, queue };
    }, 20);
    h.emit({ day: "d", attempt: 1 });
    await Bun.sleep(0);
    h.emit({ day: "d", attempt: 2 });
    await h.worker.idle();
    release();
    await Bun.sleep(0);
    expect(h.finished.map((f) => [f.attempt, f.outcome])).toEqual([
      [1, { ok: false, error: "The build timed out" }],
      [2, { ok: true, queue }],
    ]);
  });

  test("a build past the deadline is aborted, and its late result is never accepted", async () => {
    let release: () => void = () => undefined;
    const stuck = new Promise<void>((resolve) => { release = resolve; });
    let aborted: AbortSignal | null = null;
    const accepted: number[] = [];
    const h = harness({ 1: 10 }, async (_claim, signal) => {
      aborted = signal;
      await stuck;
      return { outcome: { ok: true, queue }, accept: () => accepted.push(1) };
    }, 20);
    h.emit({ day: "d", attempt: 1 });
    await h.worker.idle();
    expect(aborted!.aborted).toBe(true);
    release();
    await Bun.sleep(0);
    expect(accepted).toEqual([]);
  });

  test("a build is accepted only when todayFinish takes its queue", async () => {
    const accepted: number[] = [];
    const h = harness({ 1: 10, 2: 20 }, async (claim) => ({ outcome: { ok: true, queue }, accept: () => accepted.push(claim.attempt) }), undefined, {
      finish: (attempt) => attempt === 2,
    });
    h.emit({ day: "d", attempt: 1 });
    await h.worker.idle();
    h.emit({ day: "d", attempt: 2 });
    await h.worker.idle();
    expect(accepted).toEqual([2]);
  });

  test("after an accepted build, the session is compacted before the next job", async () => {
    const order: string[] = [];
    const h = harness({ 1: 10, 2: 20 }, async (claim) => ({
      outcome: { ok: true, queue },
      accept: () => order.push(`accept ${claim.attempt}`),
      compact: async (signal) => { order.push(`compact ${claim.attempt} ${signal.aborted ? "aborted" : "ran"}`); },
    }), undefined, { finish: (attempt) => attempt === 1 });
    h.emit({ day: "d", attempt: 1 });
    await h.worker.idle();
    h.emit({ day: "d", attempt: 2 });
    await h.worker.idle();
    expect(order, "a rejected finish neither saves nor compacts").toEqual(["accept 1", "compact 1 ran"]);
  });

  test("a new request aborts a running compaction, and is built right after", async () => {
    let compaction: AbortSignal | null = null;
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => { started = resolve; });
    const h = harness({ 1: 10, 2: 20 }, async (claim) => ({
      outcome: { ok: true, queue: { ...queue, snapshotAt: claim.startedAt } },
      accept: () => undefined,
      ...(claim.attempt === 1 ? {
        compact: (signal: AbortSignal) => new Promise<void>((resolve) => {
          compaction = signal;
          started();
          signal.addEventListener("abort", () => resolve());
        }),
      } : {}),
    }));
    h.emit({ day: "d", attempt: 1 });
    await running;
    expect(compaction!.aborted).toBe(false);
    h.emit({ day: "d", attempt: 2 });
    await h.worker.idle();
    expect(compaction!.aborted).toBe(true);
    expect(h.finished.map((f) => f.attempt)).toEqual([1, 2]);
  });

  test("a request already waiting when the build lands skips the compaction", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const signals: boolean[] = [];
    const h = harness({ 1: 10, 2: 20 }, async (claim) => {
      if (claim.attempt === 1) await gate;
      return { outcome: { ok: true, queue }, accept: () => undefined, compact: async (signal) => { signals.push(signal.aborted); } };
    });
    h.emit({ day: "d", attempt: 1 });
    await Bun.sleep(0);
    h.emit({ day: "d", attempt: 2 });
    release();
    await h.worker.idle();
    expect(signals).toEqual([true, false]);
  });

  test("transient todayClaim and todayFinish errors retry without rebuilding", async () => {
    let claimCalls = 0;
    let finishCalls = 0;
    let builds = 0;
    let accepted = 0;
    const claimIds: string[] = [];
    let receive: (pending: PendingBuild | null) => void = () => undefined;
    const worker = startTodayWorker({
      subscribe: (r) => { receive = r; return () => undefined; },
      retryDelayMs: 5,
      log: () => undefined,
      port: {
        post: async <K extends keyof TodayRoutes>(route: K, body: TodayRoutes[K][0]) => {
          if (route === "todayClaim") {
            claimCalls++;
            claimIds.push((body as TodayRoutes["todayClaim"][0]).claimId);
            if (claimCalls === 1) throw new Error("HTTP 503");
            return { startedAt: 10, mode: "update", basis: null } as TodayRoutes[K][1];
          }
          finishCalls++;
          if (finishCalls === 1) throw new Error("HTTP 503");
          return true as TodayRoutes[K][1];
        },
      },
      build: async () => {
        builds++;
        return { outcome: { ok: true, queue }, accept: () => { accepted++; } };
      },
    });
    try {
      receive({ day: "d", attempt: 1 });
      for (let i = 0; i < 40 && accepted === 0; i++) await Bun.sleep(5);
      await worker.idle();
      expect(claimCalls).toBe(2);
      expect(claimIds[0]).toBe(claimIds[1]);
      expect(builds).toBe(1);
      expect(finishCalls).toBe(2);
      expect(accepted).toBe(1);
    } finally { worker.stop(); }
  });

  test("saving the session failing after a retried finish leaves the worker up for the next request", async () => {
    let finishCalls = 0;
    const accepted: number[] = [];
    let receive: (pending: PendingBuild | null) => void = () => undefined;
    const logs: string[] = [];
    const worker = startTodayWorker({
      subscribe: (r) => { receive = r; return () => undefined; },
      retryDelayMs: 5,
      log: (line) => logs.push(line),
      port: {
        post: async <K extends keyof TodayRoutes>(route: K) => {
          if (route === "todayClaim") return { startedAt: 10, mode: "update", basis: null } as TodayRoutes[K][1];
          finishCalls++;
          if (finishCalls === 1) throw new Error("HTTP 503");
          return true as TodayRoutes[K][1];
        },
      },
      build: async ({ attempt }) => ({
        outcome: { ok: true, queue },
        accept: () => {
          if (attempt === 1) throw new Error("database or disk is full");
          accepted.push(attempt);
        },
      }),
    });
    try {
      receive({ day: "d", attempt: 1 });
      for (let i = 0; i < 40 && finishCalls < 2; i++) await Bun.sleep(5);
      await worker.idle();
      expect(logs.at(-1)).toBe("today: d attempt 1 finish failed: database or disk is full");
      receive({ day: "d", attempt: 2 });
      await worker.idle();
      expect(accepted).toEqual([2]);
    } finally { worker.stop(); }
  });

  test("stop during todayClaim posts failed and does not start the build", async () => {
    let releaseClaim!: () => void;
    const gate = new Promise<void>((resolve) => { releaseClaim = resolve; });
    const finished: TodayRoutes["todayFinish"][0][] = [];
    let builds = 0;
    let receive: (pending: PendingBuild | null) => void = () => undefined;
    const worker = startTodayWorker({
      subscribe: (r) => { receive = r; return () => undefined; },
      log: () => undefined,
      port: {
        post: async <K extends keyof TodayRoutes>(route: K, body: TodayRoutes[K][0]) => {
          if (route === "todayClaim") {
            await gate;
            return { startedAt: 10, mode: "update", basis: null } as TodayRoutes[K][1];
          }
          finished.push(body as TodayRoutes["todayFinish"][0]);
          return true as TodayRoutes[K][1];
        },
      },
      build: async () => { builds++; return { outcome: { ok: true, queue }, accept: () => undefined }; },
    });
    receive({ day: "d", attempt: 1 });
    await Bun.sleep(0);
    worker.stop();
    releaseClaim();
    await worker.idle();
    expect(builds).toBe(0);
    expect(finished).toEqual([{ day: "d", attempt: 1, outcome: { ok: false, error: "The Today worker stopped" } }]);
  });

  test("stop unsubscribes", async () => {
    const h = harness({ 1: 5 }, async () => ({ ok: true, queue }));
    h.worker.stop();
    h.emit({ day: "d", attempt: 1 });
    await h.worker.idle();
    expect(h.claimed).toEqual([]);
  });
});
