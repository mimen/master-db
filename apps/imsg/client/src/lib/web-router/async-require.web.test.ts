import { describe, expect, test } from "bun:test";

import { loadBundleAsync, resetAsyncRequireCacheForTest } from "./async-require.web";

interface MockScript {
  src: string;
  onload?: () => void;
  onerror?: () => void;
  remove: () => void;
}

describe("async-require.web", () => {
  test("loads deferred __common chunk in parallel once when meta[name=comma-common-chunk] is present", async () => {
    resetAsyncRequireCacheForTest();
    const loaded: string[] = [];
    const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
    const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, "document");
    const prevDocument = Object.getOwnPropertyDescriptor(globalThis, "document");

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: { location: { origin: "http://127.0.0.1:8399" } },
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: {
        querySelector: (selector: string) =>
          selector === 'meta[name="comma-common-chunk"]'
            ? { getAttribute: (name: string) => (name === "content" ? "/_expo/static/js/web/__common-abc.js" : null) }
            : null,
        createElement: (): MockScript => ({
          src: "",
          remove: () => undefined,
        }),
        head: {
          appendChild: (script: MockScript) => {
            loaded.push(script.src);
            queueMicrotask(() => script.onload?.());
          },
        },
      },
    });

    try {
      await loadBundleAsync("/_expo/static/js/web/thread-view-1.js");
      await loadBundleAsync("/_expo/static/js/web/settings-content-2.js");
      expect(loaded).toEqual([
        "http://127.0.0.1:8399/_expo/static/js/web/__common-abc.js",
        "http://127.0.0.1:8399/_expo/static/js/web/thread-view-1.js",
        "http://127.0.0.1:8399/_expo/static/js/web/settings-content-2.js",
      ]);
    } finally {
      resetAsyncRequireCacheForTest();
      if (hadWindow && prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
      else Reflect.deleteProperty(globalThis, "window");
      if (hadDocument && prevDocument) Object.defineProperty(globalThis, "document", prevDocument);
      else Reflect.deleteProperty(globalThis, "document");
    }
  });
});
