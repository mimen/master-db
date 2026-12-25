import { isCaughtUp } from "@/lib/live-socket";
import { signIn } from "@/lib/sign-in";
import type { CopyLink } from "./link";
import type { Answer, CopyStatus, Question } from "./port";
import type { CompareInput, SideBySide } from "./side-by-side";

export interface CopyRuntime {
  getLink(): CopyLink | null;
  getStatus(): CopyStatus;
  isFallenBack(): boolean;
  subscribeState(listener: () => void): () => void;
  subscribeFollow(key: string, listener: () => void): () => void;
  getFollow(key: string): Answer | null;
  shouldUseCopy(input: Omit<CompareInput, "ready"> & { ready?: boolean }): boolean;
  dispose(): void;
}

interface Slot {
  answer: Answer | null;
  listeners: Set<() => void>;
  stop: (() => void) | null;
}

const IDLE: CopyStatus = { loaded: false, filled: false, caughtUp: false };

function sideBySideKeyOf(followKey: string): string | null {
  try {
    const q = JSON.parse(followKey) as Question;
    switch (q.ask) {
      case "conversations": return "conversations";
      case "emailThreads": return "emailThreads";
      case "conversation": return `conversation:${q.conversationId}`;
      case "messages": return `messages:${q.conversationId}:${q.count}`;
      case "window": return q.around !== undefined ? `window:${q.conversationId}:${q.around}` : null;
      default: return null;
    }
  } catch {
    return null;
  }
}

/** How long a connected page waits for a copy that is behind before it shows the server's answers instead. */
const BEHIND_MS = 10_000;

export function createCopyRuntime(link: CopyLink, sideBySide: SideBySide | null, connected: () => boolean = () => false,
  after = (ms: number, run: () => void) => { const id = setTimeout(run, ms); return () => clearTimeout(id); }): CopyRuntime {
  let status: CopyStatus = link.status();
  const stateListeners = new Set<() => void>();
  const follows = new Map<string, Slot>();

  const emit = (set: Set<() => void>) => {
    for (const fn of set) fn();
  };
  let stuck = false;
  let stopLooking: (() => void) | null = null;
  const isFallenBack = () => stuck || (sideBySide?.isFallenBack() ?? false);
  /** Connected at two looks in a row and still behind: the copy can't catch up, or not soon, and it may be old. */
  const lookBehind = (wasConnected = false) => {
    stopLooking?.();
    stopLooking = null;
    const was = stuck;
    if (!status.filled || status.caughtUp) stuck = false;
    else {
      const isConnected = connected();
      stuck = wasConnected && isConnected;
      stopLooking = after(BEHIND_MS, () => lookBehind(isConnected));
    }
    if (stuck !== was) for (const set of [stateListeners, ...[...follows.values()].map((slot) => slot.listeners)]) emit(set);
  };

  const attach = (key: string, slot: Slot) => {
    slot.stop = link.follow(JSON.parse(key) as Question, (answer) => {
      slot.answer = answer;
      emit(slot.listeners);
    });
  };
  const detachFollows = () => {
    for (const slot of follows.values()) {
      slot.stop?.();
      slot.stop = null;
      slot.answer = null;
      emit(slot.listeners);
    }
  };

  const stopStatus = link.onStatus(() => {
    const { filled, caughtUp } = status;
    status = link.status();
    if (filled !== status.filled || caughtUp !== status.caughtUp) lookBehind();
    // A copy that starts over or falls behind may never be compared again, so what differed before no longer counts.
    if (!status.caughtUp) sideBySide?.setReady(false);
    emit(stateListeners);
    for (const slot of follows.values()) emit(slot.listeners);
  });

  lookBehind();

  const stopSideBySide = sideBySide?.subscribe(() => {
    if (sideBySide.isFallenBack()) detachFollows();
    // Back on the copy after a fall back: what the screens still ask is followed again.
    else for (const [key, slot] of follows) if (!slot.stop) attach(key, slot);
    emit(stateListeners);
  }) ?? null;

  return {
    getLink: () => link,
    getStatus: () => status,
    isFallenBack,
    subscribeState(listener) {
      stateListeners.add(listener);
      return () => { stateListeners.delete(listener); };
    },
    subscribeFollow(key, listener) {
      let slot = follows.get(key);
      if (!slot) {
        slot = { answer: null, listeners: new Set(), stop: null };
        follows.set(key, slot);
        if (!sideBySide?.isFallenBack()) attach(key, slot);
      }
      slot.listeners.add(listener);
      return () => {
        const current = follows.get(key);
        if (!current) return;
        current.listeners.delete(listener);
        if (current.listeners.size === 0) {
          current.stop?.();
          follows.delete(key);
          const sbsKey = sideBySideKeyOf(key);
          if (sbsKey) sideBySide?.clearKey(sbsKey);
        }
      };
    },
    getFollow: (key) => (isFallenBack() ? null : follows.get(key)?.answer ?? null),
    shouldUseCopy(input) {
      if (isFallenBack()) return false;
      if (!sideBySide) return true;
      const ready = status.caughtUp && (input.ready ?? true);
      if (!ready) {
        sideBySide.setReady(false);
        // Connected, the server's answer in hand is newer than a copy that is still catching up.
        return !connected();
      }
      return sideBySide.compare({ ...input, ready: true }).useCopy;
    },
    dispose() {
      stopStatus();
      stopSideBySide?.();
      stopLooking?.();
      detachFollows();
      follows.clear();
      stateListeners.clear();
    },
  };
}

export async function bootCopy(): Promise<CopyRuntime | null> {
  const url = typeof document === "undefined"
    ? null
    : document.querySelector<HTMLMetaElement>('meta[name="comma-copy-worker"]')?.content;
  if (!url || typeof Worker === "undefined") return null;
  const [{ convexClient }, { startCopy }, { sharedSideBySide }, { hearServerTerms }] = await Promise.all([
    import("@/lib/identity"),
    import("./link"),
    import("./side-by-side"),
    import("./server-terms"),
  ]);
  const link = await startCopy(convexClient);
  if (!link) return null;
  const sideBySide = sharedSideBySide();
  hearServerTerms(convexClient, sideBySide);
  // Before the sign-in Convex calls itself connected, but it has no answers that the copy could give way to.
  return createCopyRuntime(link, sideBySide, () => signIn.state() === "answered" && isCaughtUp(convexClient.connectionState()) && navigator.onLine !== false);
}
