import { afterEach, beforeEach, expect, mock, test } from "bun:test";

// Metro turns these into URLs; bun would parse the audio as code.
mock.module("../../assets/sounds/send.wav", () => ({ default: "send.wav" }));
mock.module("../../assets/sounds/receive.wav", () => ({ default: "receive.wav" }));
const { playSend } = await import("./sounds.web");

const saved = { Audio: globalThis.Audio, document: globalThis.document, raf: globalThis.requestAnimationFrame, now: performance.now, date: Date.now };
let plays = 0;
let blockMs = 0;
let clock = 0;
let frames: Array<() => void> = [];
const page = { visibilityState: "visible" };

/** Runs the frame the page asked for, then the task after it. */
const paint = async () => {
  for (const frame of frames.splice(0)) frame();
  await Bun.sleep(1);
};

beforeEach(() => {
  plays = 0;
  blockMs = 0;
  frames = [];
  page.visibilityState = "visible";
  clock += 60 * 60_000; // past any quiet spell an earlier test started
  performance.now = () => clock;
  Date.now = () => clock;
  Object.assign(globalThis, {
    document: page,
    requestAnimationFrame: (fn: () => void) => frames.push(fn),
    Audio: class {
      currentTime = 0;
      play() {
        plays++;
        clock += blockMs;
        return Promise.resolve();
      }
    },
  });
});

afterEach(() => {
  performance.now = saved.now;
  Date.now = saved.date;
  Object.assign(globalThis, { Audio: saved.Audio, document: saved.document, requestAnimationFrame: saved.raf });
});

test("the sound waits until the sent message has been drawn", async () => {
  playSend();
  expect(plays).toBe(0);
  await paint();
  expect(plays).toBe(1);
});

test("a hidden window still sounds, though it never paints", () => {
  page.visibilityState = "hidden";
  playSend();
  expect(plays).toBe(1);
});

test("sound that blocked the page goes quiet for ten minutes, then comes back", async () => {
  blockMs = 3_000;
  playSend();
  await paint();
  blockMs = 0;
  playSend();
  await paint();
  expect(plays).toBe(1);
  clock += 10 * 60_000;
  playSend();
  await paint();
  expect(plays).toBe(2);
});
