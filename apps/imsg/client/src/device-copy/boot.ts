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

export function createCopyRuntime(link: CopyLink, sideBySide: SideBySide | null): CopyRuntime {
  let status: CopyStatus = link.status();
  const stateListeners = new Set<() => void>();
  const follows = new Map<string, { answer: Answer | null; listeners: Set<() => void>; stop: (() => void) | null }>();

  const emit = (set: Set<() => void>) => {
    for (const fn of set) fn();
  };
  const isFallenBack = () => sideBySide?.isFallenBack() ?? false;

  const detachFollows = () => {
    for (const slot of follows.values()) {
      slot.stop?.();
      slot.stop = null;
      slot.answer = null;
      emit(slot.listeners);
    }
  };

  const stopStatus = link.onStatus(() => {
    status = link.status();
    emit(stateListeners);
    for (const slot of follows.values()) emit(slot.listeners);
  });

  const stopSideBySide = sideBySide?.subscribe(() => {
    if (sideBySide.isFallenBack()) detachFollows();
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
        if (!isFallenBack()) {
          const target = slot;
          target.stop = link.follow(JSON.parse(key) as Question, (answer) => {
            target.answer = answer;
            emit(target.listeners);
          });
        }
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
        return true;
      }
      return sideBySide.compare({ ...input, ready: true }).useCopy;
    },
    dispose() {
      stopStatus();
      stopSideBySide?.();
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
  const [{ convexClient }, { startCopy }, { sharedSideBySide }] = await Promise.all([
    import("@/lib/identity"),
    import("./link"),
    import("./side-by-side"),
  ]);
  const link = await startCopy(convexClient);
  return link ? createCopyRuntime(link, sharedSideBySide()) : null;
}
