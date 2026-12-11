const SEND_URL = require("../../assets/sounds/send.wav") as string;
const RECEIVE_URL = require("../../assets/sounds/receive.wav") as string;

let sendAudio: HTMLAudioElement | null = null;
let receiveAudio: HTMLAudioElement | null = null;

function play(audio: HTMLAudioElement): void {
  try {
    audio.currentTime = 0;
    void audio.play().catch(() => undefined);
  } catch {
    // Audio unavailable (autoplay policy etc.) — never break the app for a blip.
  }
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
