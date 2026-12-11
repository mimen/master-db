import { afterEach, describe, expect, test } from "bun:test";

import { createClock } from "./clock";

describe("createClock", () => {
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  const realDateNow = Date.now;

  afterEach(() => {
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    Date.now = realDateNow;
  });

  test("shares one interval across subscribers and stops when the last unsubscribes", () => {
    let fakeNow = 1_000;
    Date.now = () => fakeNow;

    let tick: (() => void) | null = null;
    let starts = 0;
    let clears = 0;
    globalThis.setInterval = ((fn: () => void) => {
      starts += 1;
      tick = fn;
      return 42 as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval;
    globalThis.clearInterval = (() => {
      clears += 1;
      tick = null;
    }) as typeof clearInterval;

    const clock = createClock(1_000);
    expect(clock.getSnapshot()).toBe(1_000);

    fakeNow = 2_500;
    let aCalls = 0;
    let bCalls = 0;
    const unsubA = clock.subscribe(() => {
      aCalls += 1;
    });
    expect(starts).toBe(1);
    expect(clock.getSnapshot()).toBe(2_500);

    const unsubB = clock.subscribe(() => {
      bCalls += 1;
    });
    expect(starts).toBe(1);

    fakeNow = 3_500;
    tick!();
    expect(clock.getSnapshot()).toBe(3_500);
    expect(aCalls).toBe(1);
    expect(bCalls).toBe(1);

    unsubA();
    expect(clears).toBe(0);
    unsubB();
    expect(clears).toBe(1);
  });
});
