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
});
