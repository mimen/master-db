import { afterPaint } from "./after-paint";

const SEND_URL = require("../../assets/sounds/send.wav") as string;
const RECEIVE_URL = require("../../assets/sounds/receive.wav") as string;

/** A play() that held the page this long means macOS audio is stuck, and the next one would hold it again. */
const BLOCKED_MS = 250;
const QUIET_MS = 10 * 60_000;

let sendAudio: HTMLAudioElement | null = null;
let receiveAudio: HTMLAudioElement | null = null;
let quietUntil = 0;

function start(audio: HTMLAudioElement): void {
  if (Date.now() < quietUntil) return;
  const from = performance.now();
  try {
    audio.currentTime = 0;
    void audio.play().catch(() => undefined);
  } catch {
    // Audio unavailable (autoplay policy etc.) — never break the app for a blip.
  }
  if (performance.now() - from > BLOCKED_MS) quietUntil = Date.now() + QUIET_MS;
}

/**
 * WebKit's play() blocks the page until macOS turns audio on, which took 88 s on a Mac whose audio service was stuck.
 * So the message draws first. A hidden window paints nothing, so there the sound starts right away.
 */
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
