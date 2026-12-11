import { expect, spyOn, test } from "bun:test";
import { RetryWork } from "./retry";

test("bridge work coalesces, retries failures and never rejects into a caller", async () => {
  let calls = 0;
  const log = spyOn(console, "error").mockImplementation(() => {});
  const work = new RetryWork("test", async () => {
    if (++calls === 1) throw new Error("offline");
  });
  try {
    work.request(100);
    work.request(100);
    await work.flush();
    expect(calls).toBe(1);
    expect(work.pending).toBe(1);
    expect(log).toHaveBeenCalledWith("comma bridge test: Error: offline");
    await work.flush();
    expect(calls).toBe(2);
    expect(work.pending).toBe(0);
    work.stop();
    work.request();
    await work.flush();
    expect(calls).toBe(2);
  } finally { work.stop(); log.mockRestore(); }
});

test("a request during a running snapshot gets a second pass", async () => {
  let calls = 0;
  const work = new RetryWork("test", async () => {
    if (++calls === 1) work.request();
  });
  work.request();
  await work.flush();
  expect(calls).toBe(2);
  work.stop();
});

test("flush marks work running before executing work's synchronous prelude", async () => {
  let active = 0;
  let maxActive = 0;
  let pendingBeforeRequest = -1;
  let pendingAfterRequest = -1;
  let timerCountBeforeRequest = 0;
  let timerCountAfterRequest = 0;
  let reentrant: Promise<void> | null = null;
  const timeoutSpy = spyOn(globalThis, "setTimeout");
  let pass = 0;
  const work = new RetryWork("test", async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    try {
      if (++pass === 1) {
        pendingBeforeRequest = work.pending;
        timerCountBeforeRequest = timeoutSpy.mock.calls.length;
        work.request(50);
        pendingAfterRequest = work.pending;
        timerCountAfterRequest = timeoutSpy.mock.calls.length;
        reentrant = work.flush();
      }
      await Promise.resolve();
    } finally {
      active--;
    }
  });
  try {
    work.request(100);
    await work.flush();
    await reentrant;
    expect(pendingBeforeRequest).toBe(1);
    expect(pendingAfterRequest).toBe(2);
    expect(timerCountAfterRequest).toBe(timerCountBeforeRequest);
    expect(maxActive).toBe(1);
    expect(pass).toBe(2);
    expect(work.pending).toBe(0);
  } finally {
    work.stop();
    timeoutSpy.mockRestore();
  }
});
