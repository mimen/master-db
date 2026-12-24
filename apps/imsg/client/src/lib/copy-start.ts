import { useCallback, useSyncExternalStore } from "react";
import type { CopyRuntime } from "@/device-copy/boot";
import type { CopyLink } from "@/device-copy/link";
import type { Answer, CopyStatus, Question } from "@/device-copy/port";
import type { CompareInput, SideBySide } from "@/device-copy/side-by-side";

const IDLE: CopyStatus = { loaded: false, filled: false, caughtUp: false };
const NOOP = () => undefined;

let started = false;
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
    .catch(NOOP);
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
  runtime = next;
  for (const fn of bootListeners) fn();
}

export function resetCopyForTests(): void {
  runtime?.dispose();
  started = false;
  runtime = null;
  for (const fn of bootListeners) fn();
}

export type { CopyLink, SideBySide };
