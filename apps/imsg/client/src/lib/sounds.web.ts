import { afterPaint } from "./after-paint";

const SEND_URL = require("../../assets/sounds/send.wav") as string;
const RECEIVE_URL = require("../../assets/sounds/receive.wav") as string;

/** A browser that wants a click first leaves the audio waiting, so give up on that sound. */
const START_MS = 1_000;

const files = new Map<string, Promise<ArrayBuffer>>();
let sounding = false;

function load(url: string): Promise<ArrayBuffer> {
  let file = files.get(url);
  if (!file) {
    file = fetch(url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`sound ${r.status}`))));
    file.catch(() => files.delete(url));
    files.set(url, file);
  }
  return file;
}

/**
 * With macOS audio stuck, one play() on an <audio> element freezes the page and keeps it from reloading. Web Audio only
 * freezes it on a second sound, so nothing plays until the last sound has ended, and each sound gets a context of its own.
 * A stuck context still says "running", so only `ended` counts.
 */
async function start(url: string): Promise<void> {
  if (sounding) return;
  sounding = true;
  let context: AudioContext | undefined;
  const done = () => {
    sounding = false;
    context?.close().catch(() => undefined);
  };
  try {
    const file = await load(url);
    context = new AudioContext();
    await Promise.race([context.resume(), new Promise((resolve) => setTimeout(resolve, START_MS))]);
    if (context.state !== "running") return done();
    const source = context.createBufferSource();
    source.buffer = await context.decodeAudioData(file.slice(0)); // decoding empties the buffer it is given
    source.connect(context.destination);
    source.onended = done;
    source.start();
  } catch {
    // Audio unavailable — never break the app for a blip.
    done();
  }
}

/** The message draws before its sound starts. A hidden window paints nothing, so there the sound starts right away. */
function play(url: string): void {
  if (typeof AudioContext === "undefined") return;
  if (document.visibilityState === "hidden") void start(url);
  else afterPaint(() => void start(url));
}

export function playSend(): void {
  play(SEND_URL);
}

let lastReceive = 0;
export function playReceive(): void {
  if (Date.now() - lastReceive < 1500) return;
  lastReceive = Date.now();
  play(RECEIVE_URL);
}
