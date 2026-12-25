import { afterEach, describe, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createCopyRuntime } from "@/device-copy/boot";
import type { CopyLink } from "@/device-copy/link";
import type { Answer, CopyStatus, Question } from "@/device-copy/port";
import { createSideBySide } from "@/device-copy/side-by-side";
import {
  getCopyLink,
  resetCopyForTests,
  setCopyRuntimeForTests,
  useCopyFollow,
  useCopyLink,
  useCopyStatus,
  useSideBySideFallenBack,
} from "./copy-start";

function makeFakeLink() {
  let status: CopyStatus = { loaded: true, filled: false, caughtUp: false };
  const statusListeners = new Set<() => void>();
  const followers = new Map<string, (answer: Answer) => void>();
  let unfollowed = 0;

  const link: CopyLink = {
    ask: async () => ({ value: [], complete: true }),
    act: async () => null,
    follow: (question, onAnswer) => {
      const key = JSON.stringify(question);
      followers.set(key, onAnswer);
      return () => {
        followers.delete(key);
        unfollowed++;
      };
    },
    status: () => status,
    onStatus: (run) => {
      statusListeners.add(run);
      return () => { statusListeners.delete(run); };
    },
  };

  return {
    link,
    emitStatus(next: CopyStatus) {
      status = next;
      for (const listener of statusListeners) listener();
    },
    emitAnswer(question: Question, answer: Answer) {
      followers.get(JSON.stringify(question))?.(answer);
    },
    followerCount: () => followers.size,
    unfollowedCount: () => unfollowed,
  };
}

afterEach(() => {
  resetCopyForTests();
});

describe("copy-start reactive singleton", () => {
  test("exposes link, status, follow updates, and side-by-side fallback reactively without useEffect", async () => {
    const dom = new JSDOM("<div id='root'></div>");
    const globals = { window: globalThis.window, document: globalThis.document };
    Object.assign(globalThis, { window: dom.window, document: dom.window.document });
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

    const fake = makeFakeLink();
    const sbs = createSideBySide({ store: null, flushAfterMs: 0 });
    setCopyRuntimeForTests(createCopyRuntime(fake.link, sbs));

    expect(getCopyLink()).toBe(fake.link);

    const question: Question = { ask: "conversations" };
    let seen: { link: CopyLink | null; status: CopyStatus; answer: Answer | null; fallenBack: boolean } | null = null;

    function Probe() {
      const link = useCopyLink();
      const status = useCopyStatus();
      const answer = useCopyFollow(question);
      const fallenBack = useSideBySideFallenBack();
      seen = { link, status, answer, fallenBack };
      return null;
    }

    const root = createRoot(globalThis.document.getElementById("root")!);
    try {
      await act(async () => { root.render(createElement(Probe)); });
      expect(seen!.link).toBe(fake.link);
      expect(seen!.status).toEqual({ loaded: true, filled: false, caughtUp: false });
      expect(seen!.answer).toBeNull();
      expect(fake.followerCount()).toBe(1);

      await act(async () => {
        fake.emitStatus({ loaded: true, filled: true, caughtUp: true });
        fake.emitAnswer(question, { value: [{ _id: "c1" }], complete: true });
      });
      expect(seen!.status).toEqual({ loaded: true, filled: true, caughtUp: true });
      expect(seen!.answer).toEqual({ value: [{ _id: "c1" }], complete: true });

      await act(async () => {
        sbs.plantDifference("conversations");
        sbs.compare({ key: "conversations", copyValue: [1], liveValue: [1], ready: true });
      });
      expect(seen!.fallenBack).toBe(false);
    } finally {
      await act(async () => { root.unmount(); });
      expect(fake.unfollowedCount()).toBe(1);
      Object.assign(globalThis, globals);
      dom.window.close();
    }
  });

  test("after a fall back, raising the copy version follows again what the screens still ask", () => {
    let time = 0;
    const timers: (() => void)[] = [];
    const sbs = createSideBySide({ store: null, now: () => time, after: (_ms, run) => { timers.push(run); return () => undefined; }, flushAfterMs: 0, views: "page" });
    const fake = makeFakeLink();
    const runtime = createCopyRuntime(fake.link, sbs);
    const question: Question = { ask: "conversations" };
    const key = JSON.stringify(question);
    const stop = runtime.subscribeFollow(key, () => undefined);
    sbs.setServer({ views: "page", version: 1 });
    sbs.compare({ key: "conversations", copyValue: [1], liveValue: [2], ready: true });
    time += 11_000;
    for (const run of timers) run();
    expect(runtime.isFallenBack()).toBe(true);
    expect(fake.followerCount()).toBe(0);

    sbs.setServer({ views: "page", version: 2 });
    expect(runtime.isFallenBack()).toBe(false);
    expect(fake.followerCount()).toBe(1);
    fake.emitAnswer(question, { value: [2], complete: true });
    expect(runtime.getFollow(key)).toEqual({ value: [2], complete: true });
    stop();
    expect(fake.followerCount()).toBe(0);
    runtime.dispose();
  });

  test("a connected page stops showing a copy that stays behind, and shows it again once it has caught up", () => {
    let online = false;
    let due: (() => void) | null = null;
    const look = () => { const run = due; due = null; run?.(); };
    const fake = makeFakeLink();
    fake.emitStatus({ loaded: true, filled: true, caughtUp: false });
    const runtime = createCopyRuntime(fake.link, createSideBySide({ store: null, flushAfterMs: 0 }), () => online,
      (_ms, run) => { due = run; return () => { due = null; }; });
    const question: Question = { ask: "conversations" };
    const key = JSON.stringify(question);
    let told = 0;
    runtime.subscribeFollow(key, () => { told++; });
    fake.emitAnswer(question, { value: ["old"], complete: true });
    for (let i = 0; i < 5; i++) look();
    expect(runtime.isFallenBack(), "offline, the copy is all there is").toBe(false);

    online = true;
    look();
    look();
    expect(runtime.isFallenBack()).toBe(true);
    expect(runtime.getFollow(key)).toBeNull();
    expect(told).toBeGreaterThan(1);

    fake.emitAnswer(question, { value: ["new"], complete: true });
    fake.emitStatus({ loaded: true, filled: true, caughtUp: true });
    expect(runtime.isFallenBack()).toBe(false);
    expect(runtime.getFollow(key)).toEqual({ value: ["new"], complete: true });
    expect(due).toBeNull();
    runtime.dispose();
  });

  test("a copy gives way only when it was connected at two looks in a row", () => {
    let online = false;
    let due: (() => void) | null = null;
    const look = () => { const run = due; due = null; run?.(); };
    const fake = makeFakeLink();
    fake.emitStatus({ loaded: true, filled: true, caughtUp: false });
    const runtime = createCopyRuntime(fake.link, null, () => online, (_ms, run) => { due = run; return () => { due = null; }; });
    look();
    // Back online just before a look. Catching up takes a moment, and that is not staying behind.
    online = true;
    look();
    expect(runtime.isFallenBack()).toBe(false);
    look();
    expect(runtime.isFallenBack()).toBe(true);
    runtime.dispose();
  });

  test("a difference seen just before the copy falls behind is not timed on while nothing compares", () => {
    let time = 0;
    const timers = new Set<() => void>();
    const sbs = createSideBySide({ store: null, now: () => time, after: (_ms, run) => { timers.add(run); return () => { timers.delete(run); }; }, flushAfterMs: 0, views: "page" });
    const fake = makeFakeLink();
    fake.emitStatus({ loaded: true, filled: true, caughtUp: true });
    const runtime = createCopyRuntime(fake.link, sbs);
    sbs.setServer({ views: "page", version: 1 });
    expect(runtime.shouldUseCopy({ key: "conversations", copyValue: [1], liveValue: [2] })).toBe(false);
    expect(timers.size).toBe(1);
    fake.emitStatus({ loaded: true, filled: true, caughtUp: false });
    time += 11_000;
    for (const run of [...timers]) run();
    expect(runtime.isFallenBack()).toBe(false);
    runtime.dispose();
  });
});
