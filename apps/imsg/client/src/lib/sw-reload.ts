/**
 * Coordinates the Reload banner with the production service worker.
 * Loaded lazily alongside ReleaseUpdateBanners so first-visit JS stays untouched.
 */
import { webUpdateAvailable, type ReleaseIdentitySnapshot } from "@shared/release-identity";

import { reloadWebClient } from "./deploy-reload";

export const SW_ACTIVATE_MESSAGE = "COMMA_ACTIVATE_UPDATE";
export const SW_NETWORK_NEXT_NAV_MESSAGE = "COMMA_NETWORK_NEXT_NAV";

const UPDATE_TIMEOUT_MS = 4_000;
const CONTROLLER_TIMEOUT_MS = 2_000;

export interface ServiceWorkerLike {
  readonly state: string;
  postMessage(message: unknown): void;
  addEventListener(type: "statechange", listener: () => void): void;
  removeEventListener(type: "statechange", listener: () => void): void;
}

export interface ServiceWorkerRegistrationLike {
  readonly waiting: ServiceWorkerLike | null;
  readonly installing: ServiceWorkerLike | null;
  update(): Promise<unknown>;
}

export interface ServiceWorkerContainerLike {
  readonly controller: ServiceWorkerLike | null;
  getRegistration(): Promise<ServiceWorkerRegistrationLike | undefined>;
  addEventListener(type: "controllerchange", listener: () => void): void;
  removeEventListener(type: "controllerchange", listener: () => void): void;
}

function defaultServiceWorker(): ServiceWorkerContainerLike | undefined {
  if (typeof globalThis.navigator === "undefined") return undefined;
  return (globalThis.navigator as Navigator & { serviceWorker?: ServiceWorkerContainerLike }).serviceWorker;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function waitForInstalled(worker: ServiceWorkerLike, timeoutMs: number): Promise<void> {
  if (worker.state === "installed" || worker.state === "activated" || worker.state === "redundant") {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      worker.removeEventListener("statechange", onChange);
      resolve();
    };
    const onChange = (): void => {
      if (worker.state === "installed" || worker.state === "activated" || worker.state === "redundant") finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    worker.addEventListener("statechange", onChange);
  });
}

function waitForControllerChange(sw: ServiceWorkerContainerLike, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      sw.removeEventListener("controllerchange", finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    sw.addEventListener("controllerchange", finish);
  });
}

let lastCheckedSha: string | null = null;

/** Asks the browser to fetch a new /sw.js in the background once a newer deployed web SHA is observed. */
export function checkServiceWorkerUpdateForSnapshot(
  snapshot: ReleaseIdentitySnapshot,
  sw: ServiceWorkerContainerLike | undefined = defaultServiceWorker(),
): void {
  if (!sw || !webUpdateAvailable(snapshot)) return;
  const sha = snapshot.deployedWeb?.webSha ?? null;
  if (!sha || sha === lastCheckedSha) return;
  lastCheckedSha = sha;
  void sw.getRegistration()
    .then((reg) => reg?.update())
    .catch(() => undefined);
}

/**
 * Reloads into the newest web release:
 * 1. Asks the Mini for the latest /sw.js first (bounded timeout so offline reload never hangs).
 * 2. If a waiting worker exists, tells it to skipWaiting and waits for controllerchange so the
 *    reloaded page comes completely from the new version.
 * 3. Otherwise tells the active worker to fetch the next navigation from the Mini first, so
 *    even a full-disk cache failure never traps the page on an old version.
 */
export async function reloadWebClientWithServiceWorker(options?: {
  readonly sw?: ServiceWorkerContainerLike;
  readonly reload?: () => void;
  readonly updateTimeoutMs?: number;
  readonly controllerTimeoutMs?: number;
}): Promise<void> {
  const sw = options && "sw" in options ? options.sw : defaultServiceWorker();
  const reload = options?.reload ?? (() => reloadWebClient());
  const updateTimeoutMs = options?.updateTimeoutMs ?? UPDATE_TIMEOUT_MS;
  const controllerTimeoutMs = options?.controllerTimeoutMs ?? CONTROLLER_TIMEOUT_MS;

  try {
    const reg = sw ? await sw.getRegistration() : undefined;
    if (sw && reg) {
      await withTimeout(reg.update().catch(() => undefined), updateTimeoutMs);
      if (reg.installing) {
        await waitForInstalled(reg.installing, updateTimeoutMs);
      }
      if (reg.waiting) {
        const changed = waitForControllerChange(sw, controllerTimeoutMs);
        reg.waiting.postMessage({ type: SW_ACTIVATE_MESSAGE });
        await changed;
      } else if (sw.controller) {
        sw.controller.postMessage({ type: SW_NETWORK_NEXT_NAV_MESSAGE });
      }
    }
  } catch {
    // Always proceed to reload even if Service Worker APIs throw.
  }

  reload();
}

export function resetSwReloadStateForTest(): void {
  lastCheckedSha = null;
}
