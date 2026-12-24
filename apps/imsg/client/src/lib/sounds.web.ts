import { afterPaint } from "./after-paint";

const SEND_URL = require("../../assets/sounds/send.wav") as string;
const RECEIVE_URL = require("../../assets/sounds/receive.wav") as string;

/** A play() that held the page this long means macOS audio is stuck, and the next one would hold it again. */
const BLOCKED_MS = 250;
const QUIET_MS = 10 * 60_000;

let sendAudio: HTMLAudioElement | null = null;
let receiveAudio: HTMLAudioElement | null = null;
let quietUntil = 0;
let sounding = false;

/**
 * With macOS audio stuck, WebKit's first play() returns but makes no sound, and the next one blocks the page until audio
 * answers: 88 s on one Mac. So nothing plays until the last sound has ended. The play() promise can settle before any
 * sound comes out, so only `ended` counts.
 */
function start(audio: HTMLAudioElement): void {
  if (sounding || Date.now() < quietUntil) return;
  const from = performance.now();
  const done = () => { sounding = false; };
  sounding = true;
  try {
    audio.onended = done;
    audio.currentTime = 0;
    void audio.play().catch(done);
  } catch {
    // Audio unavailable (autoplay policy etc.) — never break the app for a blip.
    done();
  }
  if (performance.now() - from > BLOCKED_MS) quietUntil = Date.now() + QUIET_MS;
}

/** The message draws before its sound starts. A hidden window paints nothing, so there the sound starts right away. */
function play(audio: HTMLAudioElement): void {
  if (document.visibilityState === "hidden") start(audio);
  else afterPaint(() => start(audio));
}

export function playSend(): void {
  if (typeof Audio === "undefined") return;
  sendAudio ??= new Audio(SEND_URL);
  play(sendAudio);
}

let lastReceive = 0;
export function playReceive(): void {
  if (Date.now() - lastReceive < 1500) return;
  lastReceive = Date.now();
  if (typeof Audio === "undefined") return;
  receiveAudio ??= new Audio(RECEIVE_URL);
  play(receiveAudio);
}
