import { describe, expect, test } from "bun:test";

import { createAudioPlayer, resolveAudioUri, WebAudioRecorder, RecordingPresets } from "./audio.web";
import { getImageAsync, getStringAsync, setStringAsync } from "./clipboard.web";
import { cacheDirectory, deleteAsync, EncodingType, writeAsStringAsync } from "./file-system.web";
import { impactAsync, ImpactFeedbackStyle, notificationAsync, NotificationFeedbackType, selectionAsync } from "./haptics.web";
import { StatusBar } from "./status-bar.web";

describe("web-shims", () => {
  test("audio.web resolves string and object URIs and handles missing Audio gracefully", async () => {
    expect(resolveAudioUri("/assets/send.wav")).toBe("/assets/send.wav");
    expect(resolveAudioUri({ uri: "https://example.com/a.m4a" })).toBe("https://example.com/a.m4a");
    expect(resolveAudioUri({ uri: "" })).toBeNull();
    expect(resolveAudioUri(null)).toBeNull();
    expect(resolveAudioUri(42)).toBeNull();

    const player = createAudioPlayer(null);
    expect(player.playing).toBe(false);
    expect(player.duration).toBe(0);
    await player.seekTo(5);
    player.setPlaybackRate(1.5);
    player.pause();
    player.remove();

    const recorder = new WebAudioRecorder(RecordingPresets.HIGH_QUALITY);
    expect(recorder.isRecording).toBe(false);
    expect(recorder.getStatus()).toEqual({
      canRecord: false,
      isRecording: false,
      durationMillis: 0,
      mediaServicesDidReset: false,
      url: null,
    });
  });

  test("clipboard.web writes and reads via navigator.clipboard when present", async () => {
    const prevNavigator = globalThis.navigator;
    let stored = "";
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (text: string) => {
            stored = text;
          },
          readText: async () => stored,
        },
      },
    });
    try {
      expect(await setStringAsync("hello")).toBe(true);
      expect(await getStringAsync()).toBe("hello");
      expect(await getImageAsync()).toBeNull();
    } finally {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNavigator });
    }
  });

  test("no-op web stubs return expected shapes", async () => {
    expect(StatusBar()).toBeNull();
    expect(cacheDirectory).toBeNull();
    expect(EncodingType.Base64).toBe("base64");
    await writeAsStringAsync();
    await deleteAsync();
    expect(ImpactFeedbackStyle.Light).toBe("light");
    expect(NotificationFeedbackType.Error).toBe("error");
    await impactAsync();
    await notificationAsync();
    await selectionAsync();
  });
});
