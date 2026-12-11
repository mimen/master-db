import { describe, expect, spyOn, test } from "bun:test";
import fc from "fast-check";
import { RetryWork } from "./retry";

type TimerEntry = {
  id: number;
  delay: number;
  cb: () => void;
  cleared: boolean;
  fired: boolean;
};

/** Captures setTimeout/clearTimeout calls deterministically without real sleeps. */
function captureTimers() {
  const scheduled: TimerEntry[] = [];
  let nextId = 1;
  const setSpy = spyOn(globalThis, "setTimeout").mockImplementation(((cb: () => void, ms?: number) => {
    const entry: TimerEntry = { id: nextId++, delay: Number(ms ?? 0), cb, cleared: false, fired: false };
    scheduled.push(entry);
    return Object.assign(entry, { unref() {} }) as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout);
  const clearSpy = spyOn(globalThis, "clearTimeout").mockImplementation(((handle: unknown) => {
    const entry = scheduled.find((e) => e === handle);
    if (entry) entry.cleared = true;
  }) as unknown as typeof clearTimeout);
  return {
    scheduled,
    active: () => scheduled.filter((e) => !e.cleared && !e.fired),
    restore: () => { setSpy.mockRestore(); clearSpy.mockRestore(); },
  };
}

describe("RetryWork property invariants", () => {
  test("exponential backoff follows min(60_000, 1000 * 2^min(k-1, 6)) and resets on success", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.boolean(), { minLength: 1, maxLength: 14 }),
          async (outcomes) => {
            const timers = captureTimers();
            try {
              let idx = 0;
              const work = new RetryWork("prop", async () => {
                const ok = outcomes[idx++] ?? true;
                if (!ok) throw new Error(`fail-${idx}`);
              });
              let consecutiveFailures = 0;
              for (let step = 0; step < outcomes.length; step++) {
                const prevScheduled = timers.scheduled.length;
                if (work.pending === 0) work.request(0);
                await work.flush();
                if (outcomes[step]) {
                  consecutiveFailures = 0;
                  expect(work.pending).toBe(0);
                  expect(timers.active()).toHaveLength(0);
                } else {
                  consecutiveFailures++;
                  expect(work.pending).toBe(1);
                  const expectedDelay = Math.min(60_000, 1000 * 2 ** Math.min(consecutiveFailures - 1, 6));
                  const added = timers.scheduled.slice(prevScheduled);
                  expect(added.length).toBeGreaterThanOrEqual(1);
                  const retryTimer = added[added.length - 1]!;
                  expect(retryTimer.delay).toBe(expectedDelay);
                  expect(retryTimer.delay).toBeGreaterThanOrEqual(1000);
                  expect(retryTimer.delay).toBeLessThanOrEqual(60_000);
                }
              }
              work.stop();
              expect(timers.active()).toHaveLength(0);
            } finally {
              timers.restore();
            }
          },
        ),
        { numRuns: 60 },
      );
    } finally {
      log.mockRestore();
    }
  });

  test("coalescing never schedules overlapping timers, flush cancels armed timer, and stop suppresses future work", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 0, max: 5000 }), { minLength: 1, maxLength: 8 }),
        fc.integer({ min: 0, max: 4 }),
        async (delays, postStopRequests) => {
          const timers = captureTimers();
          try {
            let calls = 0;
            const work = new RetryWork("coalesce", async () => { calls++; });

            // Clean flush is a strict no-op (never enters running state, even synchronously before await).
            const cleanFlush = work.flush();
            expect(work.pending).toBe(0);
            await cleanFlush;
            expect(calls).toBe(0);
            expect(work.pending).toBe(0);

            for (const d of delays) {
              work.request(d);
              expect(timers.active()).toHaveLength(1);
              expect(work.pending).toBe(1);
            }
            expect(timers.scheduled).toHaveLength(1);
            expect(timers.scheduled[0]!.delay).toBe(delays[0]);

            // Explicit flush clears the armed timer and runs work exactly once.
            await work.flush();
            expect(timers.scheduled[0]!.cleared).toBe(true);
            expect(timers.active()).toHaveLength(0);
            expect(calls).toBe(1);
            expect(work.pending).toBe(0);

            // Second clean flush is still a no-op.
            await work.flush();
            expect(calls).toBe(1);

            // Arm a timer then stop: timer must be cleared, and flushing while stopped+dirty never enters running state.
            work.request(250);
            expect(timers.active()).toHaveLength(1);
            work.stop();
            expect(timers.active()).toHaveLength(0);
            const stoppedDirtyFlush = work.flush();
            expect(work.pending).toBe(1);
            await stoppedDirtyFlush;
            expect(calls).toBe(1);

            const beforePostStopTimers = timers.scheduled.length;
            const workAfterStop = new RetryWork("stopped", async () => { calls++; });
            workAfterStop.stop();
            for (let i = 0; i < postStopRequests; i++) {
              workAfterStop.request(10);
              expect(workAfterStop.pending).toBe(0);
            }
            await workAfterStop.flush();
            expect(timers.scheduled.length).toBe(beforePostStopTimers);
            expect(calls).toBe(1);
          } finally {
            timers.restore();
          }
        },
      ),
      { numRuns: 50 },
    );
  });

  test("pending equals 2 while running and re-dirtied, never spawns concurrent runs, and re-runs once", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 6 }),
        async (reRequests) => {
          const timers = captureTimers();
          try {
            let activeRuns = 0;
            let maxConcurrency = 0;
            let runs = 0;
            let pendingWhileRunningClean = -1;
            let pendingWhileRunningDirty = -1;
            let release!: () => void;
            const gate = new Promise<void>((r) => { release = r; });

            const work = new RetryWork("reentrant", async () => {
              runs++;
              activeRuns++;
              maxConcurrency = Math.max(maxConcurrency, activeRuns);
              if (runs === 1) {
                // Yield one microtask so flush()'s `this.running = ...` assignment completes on main.
                await Promise.resolve();
                pendingWhileRunningClean = work.pending;
                for (let i = 0; i < reRequests; i++) work.request(50);
                pendingWhileRunningDirty = work.pending;
                // Re-requesting while running must never arm a timer.
                expect(timers.active()).toHaveLength(0);
                await gate;
              }
              activeRuns--;
            });

            work.request();
            const firstFlush = work.flush();
            const secondFlush = work.flush();
            release();
            await Promise.all([firstFlush, secondFlush]);

            expect(maxConcurrency).toBe(1);
            expect(pendingWhileRunningClean).toBe(1);
            expect(pendingWhileRunningDirty).toBe(2);
            expect(runs).toBe(2);
            expect(work.pending).toBe(0);
            work.stop();
          } finally {
            timers.restore();
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});
