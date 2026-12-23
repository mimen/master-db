import { afterEach, describe, expect, test } from "bun:test";

import {
  checkServiceWorkerUpdateForSnapshot,
  reloadWebClientWithServiceWorker,
  resetSwReloadStateForTest,
  SW_ACTIVATE_MESSAGE,
  SW_NETWORK_NEXT_NAV_MESSAGE,
  type ServiceWorkerContainerLike,
  type ServiceWorkerLike,
  type ServiceWorkerRegistrationLike,
} from "./sw-reload";

afterEach(() => {
  resetSwReloadStateForTest();
});

function fakeWorker(initialState = "installed"): ServiceWorkerLike & {
  messages: unknown[];
  setState(next: string): void;
} {
  let state = initialState;
  const listeners = new Set<() => void>();
  return {
    messages: [],
    get state() { return state; },
    postMessage(message: unknown) { this.messages.push(message); },
    addEventListener(_type, listener) { listeners.add(listener); },
    removeEventListener(_type, listener) { listeners.delete(listener); },
    setState(next: string) {
      state = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

function fakeContainer(options: {
  controller?: ServiceWorkerLike | null;
  registration?: ServiceWorkerRegistrationLike;
}): ServiceWorkerContainerLike & { fireControllerChange(): void } {
  const listeners = new Set<() => void>();
  return {
    controller: options.controller ?? null,
    getRegistration: async () => options.registration,
    addEventListener(_type, listener) { listeners.add(listener); },
    removeEventListener(_type, listener) { listeners.delete(listener); },
    fireControllerChange() {
      for (const listener of [...listeners]) listener();
    },
  };
}

describe("sw-reload", () => {
  test("calls reg.update, activates a waiting worker on Reload, waits for controllerchange, then reloads", async () => {
    const waiting = fakeWorker("installed");
    let updateCalls = 0;
    let reloads = 0;
    const sw = fakeContainer({
      controller: fakeWorker("activated"),
      registration: {
        waiting,
        installing: null,
        update: async () => { updateCalls += 1; },
      },
    });
    const origPost = waiting.postMessage.bind(waiting);
    waiting.postMessage = (message: unknown) => {
      origPost(message);
      queueMicrotask(() => sw.fireControllerChange());
    };

    await reloadWebClientWithServiceWorker({ sw, reload: () => { reloads += 1; } });

    expect(updateCalls).toBe(1);
    expect(waiting.messages).toEqual([{ type: SW_ACTIVATE_MESSAGE }]);
    expect(reloads).toBe(1);
  });

  test("tells the active worker to try the Mini first when no waiting worker exists", async () => {
    const controller = fakeWorker("activated");
    let reloads = 0;
    const sw = fakeContainer({
      controller,
      registration: {
        waiting: null,
        installing: null,
        update: async () => {},
      },
    });

    await reloadWebClientWithServiceWorker({ sw, reload: () => { reloads += 1; } });

    expect(controller.messages).toEqual([{ type: SW_NETWORK_NEXT_NAV_MESSAGE }]);
    expect(reloads).toBe(1);
  });

  test("still reloads when update() hangs or fails offline", async () => {
    const controller = fakeWorker("activated");
    let reloads = 0;
    const sw = fakeContainer({
      controller,
      registration: {
        waiting: null,
        installing: null,
        update: () => new Promise(() => {}),
      },
    });

    const start = performance.now();
    await reloadWebClientWithServiceWorker({
      sw,
      reload: () => { reloads += 1; },
      updateTimeoutMs: 30,
      controllerTimeoutMs: 30,
    });
    expect(performance.now() - start).toBeLessThan(500);
    expect(reloads).toBe(1);
  });

  test("checks for a service worker update once per newer deployed web SHA", async () => {
    let updateCalls = 0;
    const sw = fakeContainer({
      registration: {
        waiting: null,
        installing: null,
        update: async () => { updateCalls += 1; },
      },
    });
    const snapshot = {
      running: { environment: "production" as const, branch: null, webSha: "1".repeat(40) },
      deployedWeb: { environment: "production" as const, branch: null, webSha: "2".repeat(40) },
      shell: { runningSha: null, stagedSha: null },
    };
    checkServiceWorkerUpdateForSnapshot(snapshot, sw);
    checkServiceWorkerUpdateForSnapshot(snapshot, sw);
    await Promise.resolve();
    expect(updateCalls).toBe(1);
  });
});
