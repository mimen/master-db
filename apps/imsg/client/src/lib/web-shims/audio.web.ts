import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

export type AudioSource = string | number | { readonly uri?: string | null } | null | undefined;

export interface AudioStatus {
  readonly playing: boolean;
  readonly currentTime: number;
  readonly duration: number;
  readonly didJustFinish: boolean;
  readonly isLoaded: boolean;
  readonly playbackRate: number;
  readonly mute: boolean;
  readonly loop: boolean;
  readonly isBuffering: boolean;
}

export interface AudioPlayer {
  readonly playing: boolean;
  readonly currentTime: number;
  readonly duration: number;
  play(): void;
  pause(): void;
  seekTo(seconds: number): Promise<void>;
  setPlaybackRate(rate: number): void;
  replace(source: AudioSource): void;
  remove(): void;
  _subscribe(listener: () => void): () => void;
  _getSnapshot(): AudioStatus;
}

export function resolveAudioUri(source: AudioSource): string | null {
  if (typeof source === "string") return source || null;
  if (source && typeof source === "object" && typeof source.uri === "string") {
    return source.uri || null;
  }
  return null;
}

function safeDuration(value: number): number {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

const IDLE_STATUS: AudioStatus = {
  playing: false,
  currentTime: 0,
  duration: 0,
  didJustFinish: false,
  isLoaded: false,
  playbackRate: 1,
  mute: false,
  loop: false,
  isBuffering: false,
};

function readMediaStatus(media: HTMLAudioElement | null): AudioStatus {
  if (!media) return IDLE_STATUS;
  const playing = !media.paused && !media.ended && media.readyState > 0;
  return {
    playing,
    currentTime: safeDuration(media.currentTime),
    duration: safeDuration(media.duration),
    didJustFinish: media.ended,
    isLoaded: media.readyState >= 1,
    playbackRate: media.playbackRate,
    mute: media.muted,
    loop: media.loop,
    isBuffering: false,
  };
}

function sameStatus(a: AudioStatus, b: AudioStatus): boolean {
  return (
    a.playing === b.playing &&
    a.currentTime === b.currentTime &&
    a.duration === b.duration &&
    a.didJustFinish === b.didJustFinish &&
    a.isLoaded === b.isLoaded &&
    a.playbackRate === b.playbackRate &&
    a.mute === b.mute &&
    a.loop === b.loop
  );
}

const MEDIA_EVENTS = ["play", "pause", "ended", "timeupdate", "loadedmetadata", "durationchange", "ratechange", "seeked"] as const;

export function createAudioPlayer(source: AudioSource): AudioPlayer {
  const listeners = new Set<() => void>();
  let media: HTMLAudioElement | null = null;
  let snapshot: AudioStatus = IDLE_STATUS;

  const emit = () => {
    const next = readMediaStatus(media);
    if (sameStatus(snapshot, next)) return;
    snapshot = next;
    for (const listener of listeners) listener();
  };

  const detach = () => {
    if (!media) return;
    for (const event of MEDIA_EVENTS) media.removeEventListener(event, emit);
    media.pause();
    media.src = "";
    media = null;
  };

  const attach = (nextSource: AudioSource) => {
    detach();
    const uri = resolveAudioUri(nextSource);
    if (!uri || typeof Audio === "undefined") {
      emit();
      return;
    }
    const audio = new Audio(uri);
    audio.preload = "metadata";
    for (const event of MEDIA_EVENTS) audio.addEventListener(event, emit);
    media = audio;
    emit();
  };

  attach(source);

  return {
    get playing() {
      return snapshot.playing;
    },
    get currentTime() {
      return snapshot.currentTime;
    },
    get duration() {
      return snapshot.duration;
    },
    play() {
      if (!media) return;
      void media.play().catch(() => undefined);
    },
    pause() {
      media?.pause();
    },
    async seekTo(seconds: number) {
      if (!media) return;
      media.currentTime = Math.max(0, seconds);
      emit();
    },
    setPlaybackRate(rate: number) {
      if (!media) return;
      media.playbackRate = rate;
      emit();
    },
    replace(nextSource: AudioSource) {
      attach(nextSource);
    },
    remove() {
      detach();
      listeners.clear();
    },
    _subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    _getSnapshot() {
      return snapshot;
    },
  };
}

export function useAudioPlayer(source: AudioSource): AudioPlayer {
  const uri = resolveAudioUri(source);
  const playerRef = useRef<AudioPlayer | null>(null);

  if (!playerRef.current) {
    playerRef.current = createAudioPlayer(null);
  }

  useEffect(() => {
    const player = playerRef.current!;
    player.replace(uri);
    return () => {
      player.replace(null);
    };
  }, [uri]);

  return playerRef.current;
}

export function useAudioPlayerStatus(player: AudioPlayer): AudioStatus {
  return useSyncExternalStore(
    (listener) => player._subscribe(listener),
    () => player._getSnapshot(),
    () => IDLE_STATUS,
  );
}

export interface PermissionResponse {
  readonly status: "granted" | "denied" | "undetermined";
  readonly granted: boolean;
  readonly canAskAgain: boolean;
  readonly expires: "never";
}

async function requestRecordingPermissionsAsync(): Promise<PermissionResponse> {
  try {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      return { status: "denied", granted: false, canAskAgain: true, expires: "never" };
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    return { status: "granted", granted: true, canAskAgain: true, expires: "never" };
  } catch {
    return { status: "denied", granted: false, canAskAgain: true, expires: "never" };
  }
}

export const AudioModule = {
  requestRecordingPermissionsAsync,
  getRecordingPermissionsAsync: requestRecordingPermissionsAsync,
};

export interface RecordingOptions {
  readonly web?: {
    readonly mimeType?: string;
    readonly bitsPerSecond?: number;
  };
}

export const RecordingPresets = {
  HIGH_QUALITY: {
    web: { mimeType: "audio/webm", bitsPerSecond: 128_000 },
  },
  LOW_QUALITY: {
    web: { mimeType: "audio/webm", bitsPerSecond: 64_000 },
  },
} as const;

export interface RecorderState {
  readonly canRecord: boolean;
  readonly isRecording: boolean;
  readonly durationMillis: number;
  readonly mediaServicesDidReset: boolean;
  readonly url: string | null;
}

export class WebAudioRecorder {
  uri: string | null = null;
  private options: RecordingOptions;
  private mediaRecorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private prepareSeq = 0;
  private startedAt = 0;
  private elapsedMs = 0;
  private recording = false;
  private listeners = new Set<() => void>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private tickIntervalMs = 100;
  private snapshot: RecorderState = {
    canRecord: false,
    isRecording: false,
    durationMillis: 0,
    mediaServicesDidReset: false,
    url: null,
  };

  constructor(options: RecordingOptions) {
    this.options = options;
  }

  get isRecording(): boolean {
    return this.mediaRecorder?.state === "recording";
  }

  private refreshTick(): void {
    const active = this.isRecording && this.listeners.size > 0;
    if (active && this.tickTimer === null) {
      this.tickTimer = setInterval(() => {
        if (this.isRecording) this.emit();
        else this.refreshTick();
      }, this.tickIntervalMs);
    } else if (!active && this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private emit(): void {
    this.snapshot = this.getStatus();
    this.refreshTick();
    for (const listener of this.listeners) listener();
  }

  _subscribe(listener: () => void, intervalMs = 100): () => void {
    this.tickIntervalMs = intervalMs;
    this.listeners.add(listener);
    this.refreshTick();
    return () => {
      this.listeners.delete(listener);
      this.refreshTick();
    };
  }

  _getSnapshot(): RecorderState {
    return this.snapshot;
  }

  private releaseStream(): void {
    if (!this.stream) return;
    for (const track of this.stream.getTracks()) track.stop();
    this.stream = null;
  }

  release(): void {
    this.prepareSeq += 1;
    const recorder = this.mediaRecorder;
    this.mediaRecorder = null;
    if (recorder && recorder.state !== "inactive") {
      try { recorder.stop(); } catch { /* already stopped */ }
    }
    this.chunks = [];
    this.elapsedMs = 0;
    this.recording = false;
    this.releaseStream();
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  async prepareToRecordAsync(): Promise<void> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("No media devices available");
    }
    const seq = ++this.prepareSeq;
    this.releaseStream();
    this.mediaRecorder = null;
    this.chunks = [];
    this.startedAt = 0;
    this.elapsedMs = 0;
    this.recording = false;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (seq !== this.prepareSeq) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    this.releaseStream();
    this.stream = stream;

    const recorderOpts: MediaRecorderOptions = {};
    const mimeType = this.options.web?.mimeType ?? "audio/webm";
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(mimeType)) {
      recorderOpts.mimeType = mimeType;
    }
    if (this.options.web?.bitsPerSecond) {
      recorderOpts.bitsPerSecond = this.options.web.bitsPerSecond;
    }

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, recorderOpts);
    } catch (error) {
      this.releaseStream();
      throw error;
    }
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) this.chunks.push(event.data);
    });
    recorder.addEventListener("start", () => {
      this.startedAt = Date.now();
      this.elapsedMs = 0;
      this.recording = true;
      this.emit();
    });
    recorder.addEventListener("pause", () => {
      this.elapsedMs = this.durationMillis();
      this.recording = false;
      this.emit();
    });
    recorder.addEventListener("resume", () => {
      this.startedAt = Date.now();
      this.recording = true;
      this.emit();
    });
    recorder.addEventListener("stop", () => {
      this.elapsedMs = 0;
      this.recording = false;
      for (const track of stream.getTracks()) track.stop();
      if (this.stream === stream) this.stream = null;
      this.emit();
    });
    this.mediaRecorder = recorder;
    this.emit();
  }

  record(): void {
    if (!this.mediaRecorder) {
      throw new Error("Cannot start recording without prepareToRecordAsync()");
    }
    if (this.mediaRecorder.state === "paused") {
      this.mediaRecorder.resume();
    } else {
      this.mediaRecorder.start();
    }
  }

  pause(): void {
    this.mediaRecorder?.pause();
  }

  async stop(): Promise<void> {
    const recorder = this.mediaRecorder;
    if (!recorder) {
      throw new Error("Cannot stop recording without prepareToRecordAsync()");
    }
    this.mediaRecorder = null;
    if (recorder.state === "inactive") {
      this.releaseStream();
      this.emit();
      return;
    }
    const done = new Promise<void>((resolve, reject) => {
      recorder.addEventListener("stop", () => resolve(), { once: true });
      recorder.addEventListener("error", () => reject(new Error("Audio recording failed")), { once: true });
    });
    try {
      recorder.stop();
      await done;
    } finally {
      this.releaseStream();
    }
    const blob = new Blob(this.chunks, { type: recorder.mimeType || this.options.web?.mimeType || "audio/webm" });
    this.chunks = [];
    this.uri = URL.createObjectURL(blob);
    this.emit();
  }

  durationMillis(): number {
    if (this.recording && this.startedAt > 0) {
      return this.elapsedMs + (Date.now() - this.startedAt);
    }
    return this.elapsedMs;
  }

  getStatus(): RecorderState {
    const state = this.mediaRecorder?.state;
    return {
      canRecord: state === "recording" || state === "inactive",
      isRecording: state === "recording",
      durationMillis: this.durationMillis(),
      mediaServicesDidReset: false,
      url: this.uri,
    };
  }
}

export function useAudioRecorder(options: RecordingOptions): WebAudioRecorder {
  const recorderRef = useRef<WebAudioRecorder | null>(null);
  if (!recorderRef.current) {
    recorderRef.current = new WebAudioRecorder(options);
  }
  useEffect(() => () => {
    recorderRef.current?.release();
  }, []);
  return recorderRef.current;
}

export function useAudioRecorderState(recorder: WebAudioRecorder, intervalMs = 100): RecorderState {
  const subscribe = useCallback(
    (listener: () => void) => recorder._subscribe(listener, intervalMs),
    [recorder, intervalMs],
  );
  const getSnapshot = useCallback(() => recorder._getSnapshot(), [recorder]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
