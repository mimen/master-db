import type { ConvexReactClient } from "convex/react";
import { useCallback, useSyncExternalStore } from "react";
import type { CopyRuntime } from "@/device-copy/boot";
import type { CopyLink } from "@/device-copy/link";
import type { Answer, CopyStatus, Question } from "@/device-copy/port";
import type { CompareInput, SideBySide } from "@/device-copy/side-by-side";
import { isCaughtUp } from "./live-socket";

const IDLE: CopyStatus = { loaded: false, filled: false, caughtUp: false };
const NOOP = () => undefined;
const NO_SUBSCRIPTION = () => NOOP;

let started = false;
/** Whether it is known if this device has a copy. */
let settled = false;
let runtime: CopyRuntime | null = null;
const bootListeners = new Set<() => void>();

/** Starts the device copy on first reader/mount while keeping its runtime in a deferred chunk. */
export function startCopyNow(): void {
  if (started || typeof document === "undefined") return;
  started = true;
  void import("@/device-copy/boot")
    .then(({ bootCopy }) => bootCopy())
    .then((next) => {
      if (!next) return;
      runtime = next;
      for (const fn of bootListeners) fn();
    })
    .catch(NOOP)
    .finally(() => {
      settled = true;
      if (!runtime) for (const fn of bootListeners) fn();
    });
}

export const getCopyLink = (): CopyLink | null => runtime?.getLink() ?? null;

function subscribeState(listener: () => void): () => void {
  startCopyNow();
  let unsubRuntime = runtime?.subscribeState(listener) ?? null;
  const onBoot = () => {
    unsubRuntime?.();
    unsubRuntime = runtime?.subscribeState(listener) ?? null;
    listener();
  };
  bootListeners.add(onBoot);
  return () => {
    bootListeners.delete(onBoot);
    unsubRuntime?.();
  };
}

export const useCopyLink = (): CopyLink | null => useSyncExternalStore(subscribeState, getCopyLink, () => null);
export const useCopyStatus = (): CopyStatus => useSyncExternalStore(subscribeState, () => runtime?.getStatus() ?? IDLE, () => IDLE);
export const useSideBySideFallenBack = (): boolean =>
  useSyncExternalStore(subscribeState, () => runtime?.isFallenBack() ?? false, () => false);

/** Runs `listener` on every change of what `copyIsBehind` reads from the copy. */
export const onCopyState = subscribeState;

/** Every query has the server's answer as of now. The browser can know of a lost network before the connection does. */
export const isConnected = (client: Pick<ConvexReactClient, "connectionState">): boolean =>
  isCaughtUp(client.connectionState()) && (typeof navigator === "undefined" || navigator.onLine !== false);

/**
 * Whether the screens may lack something the server has. They may while the copy has not caught up, and before a copy
 * has loaded, when they show the list saved at the last launch. The page learns of a lost connection before the copy's
 * own status does. Without a copy, while it first fills and after a fall back, the screens show the server's own answers.
 */
export function copyIsBehind(client: Pick<ConvexReactClient, "connectionState">): boolean {
  if (!runtime) return started && !settled && !isConnected(client);
  if (runtime.isFallenBack()) return false;
  const { loaded, filled, caughtUp } = runtime.getStatus();
  if (filled) return !caughtUp || !isConnected(client);
  return !loaded && !isConnected(client);
}

/** Every start shows the copy for a moment before the server has answered. Older than that, it has to say so. */
const OLD_AFTER_MS = 3_000;
let showing = 0;
let oldTimer: ReturnType<typeof setTimeout>;
let isOld = false;
const oldListeners = new Set<() => void>();
function setOld(next: boolean): void {
  if (isOld === next) return;
  isOld = next;
  for (const fn of oldListeners) fn();
}
function onOld(run: () => void): () => void {
  oldListeners.add(run);
  return () => { oldListeners.delete(run); };
}
function countShowing(): () => void {
  if (showing++ === 0) oldTimer = setTimeout(setOld, OLD_AFTER_MS, true);
  return () => {
    if (--showing > 0) return;
    clearTimeout(oldTimer);
    setOld(false);
  };
}
const nothing = () => 0;

/** Called by whatever shows rows, with whether they are the copy's. While the copy is behind, they count as old. */
export function useShowsCopy(shows: boolean): void {
  const { caughtUp } = useCopyStatus();
  useSyncExternalStore(shows && !caughtUp ? countShowing : NO_SUBSCRIPTION, nothing, nothing);
}

/** Whether something on screen comes from a copy that is behind, connected or not. The offline bar says so. */
export const useOldOnScreen = (): boolean => useSyncExternalStore(onOld, () => isOld, () => false);

/** Whether there is a copy that has not said yet how far it is: its rows may still replace what a screen shows, with older ones. */
export function copyIsLoading(): boolean {
  if (!runtime || runtime.isFallenBack()) return false;
  const { loaded, filled } = runtime.getStatus();
  return !loaded && !filled;
}

/** Follows one question on the device copy via useSyncExternalStore (zero useEffects). */
export function useCopyFollow(question: Question | null): Answer | null {
  const key = question ? JSON.stringify(question) : null;
  const subscribe = useCallback((listener: () => void) => {
    if (!key) return NOOP;
    startCopyNow();
    let unsubFollow = runtime?.subscribeFollow(key, listener) ?? null;
    const onBoot = () => {
      unsubFollow?.();
      unsubFollow = runtime?.subscribeFollow(key, listener) ?? null;
      listener();
    };
    bootListeners.add(onBoot);
    return () => {
      bootListeners.delete(onBoot);
      unsubFollow?.();
    };
  }, [key]);
  const snapshot = useCallback(() => (key ? runtime?.getFollow(key) ?? null : null), [key]);
  return useSyncExternalStore(subscribe, snapshot, () => null);
}

/** Compares copy vs live answer when ready and caught up; returns true when the screen should display the copy. */
export function shouldUseCopy(input: Omit<CompareInput, "ready"> & { ready?: boolean }): boolean {
  return runtime ? runtime.shouldUseCopy(input) : true;
}

export function setCopyRuntimeForTests(next: CopyRuntime | null): void {
  runtime?.dispose();
  started = true;
  settled = true;
  runtime = next;
  for (const fn of bootListeners) fn();
}

export function resetCopyForTests(): void {
  runtime?.dispose();
  started = false;
  settled = false;
  runtime = null;
  for (const fn of bootListeners) fn();
}

export type { CopyLink, SideBySide };
