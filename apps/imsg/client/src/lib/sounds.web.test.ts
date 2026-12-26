import { afterEach, beforeEach, expect, mock, test } from "bun:test";

// Metro turns these into URLs; bun would parse the audio as code.
mock.module("../../assets/sounds/send.wav", () => ({ default: "send.wav" }));
mock.module("../../assets/sounds/receive.wav", () => ({ default: "receive.wav" }));
const { playReceive, playSend } = await import("./sounds.web");

const saved = { AudioContext: globalThis.AudioContext, document: globalThis.document, raf: globalThis.requestAnimationFrame, fetch: globalThis.fetch };
let starts = 0;
let open = 0;
let stuck = false;
let refused = false;
let offline = false;
let end = () => {};
let frames: Array<() => void> = [];
const page = { visibilityState: "visible" };

/** Runs the frame the page asked for, then what follows it. */
const paint = async () => {
  for (const frame of frames.splice(0)) frame();
  await Bun.sleep(5);
};

beforeEach(() => {
  end();
  starts = 0;
  open = 0;
  stuck = false;
  refused = false;
  offline = false;
  frames = [];
  page.visibilityState = "visible";
  Object.assign(globalThis, {
    document: page,
    requestAnimationFrame: (fn: () => void) => frames.push(fn),
    fetch: () => (offline ? Promise.reject(new Error("offline")) : Promise.resolve(new Response(new Uint8Array(8)))),
    AudioContext: class {
      state = refused ? "suspended" : "running";
      constructor() { open++; }
      resume() { return Promise.resolve(); }
      close() { open--; return Promise.resolve(); }
      decodeAudioData() { return Promise.resolve({}); }
      createBufferSource() {
        const source = {
          onended: null as (() => void) | null,
          connect() {},
          start() {
            starts++;
            end = () => source.onended?.();
            if (!stuck) queueMicrotask(() => source.onended?.());
          },
        };
        return source;
      }
    },
  });
});

afterEach(() => {
  Object.assign(globalThis, { AudioContext: saved.AudioContext, document: saved.document, requestAnimationFrame: saved.raf, fetch: saved.fetch });
});

test("the sound waits until the sent message has been drawn", async () => {
  playSend();
  await Bun.sleep(5);
  expect(starts).toBe(0);
  await paint();
  expect(starts).toBe(1);
  expect(open).toBe(0);
});

test("a hidden window still sounds, though it never paints", async () => {
  page.visibilityState = "hidden";
  playSend();
  await Bun.sleep(5);
  expect(starts).toBe(1);
});

test("nothing plays until the last sound has ended, since that would freeze the page", async () => {
  stuck = true;
  playSend();
  await paint();
  playSend();
  await paint();
  expect(starts).toBe(1);
  expect(open).toBe(1);
  stuck = false;
  end();
  playSend();
  await paint();
  expect(starts).toBe(2);
});

test("a refused or missing sound does not silence the next one", async () => {
  refused = true;
  playSend();
  await paint();
  expect(starts).toBe(0);
  expect(open).toBe(0);
  refused = false;
  offline = true;
  playReceive();
  await paint();
  expect(starts).toBe(0);
  offline = false;
  playSend();
  await paint();
  expect(starts).toBe(1);
});
