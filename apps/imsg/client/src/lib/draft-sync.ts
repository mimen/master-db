export type RemoteDraft = { text: string; updatedAt: number } | null;

type MergeState = {
  text: string;
  /** Last text Convex confirmed for this conversation, if any. */
  confirmed?: string;
  focused: boolean;
  dirty: boolean;
  pending: boolean;
  initial: boolean;
  updatedAt: number;
};

export function mergeRemoteDraft(state: MergeState, remote: RemoteDraft): string | undefined {
  // An empty focused input (e.g. right after sending) still accepts an incoming remote/agent draft.
  if (state.pending || (state.focused && state.dirty && state.text !== "")) return undefined;
  // Keep a nonempty initial local draft only when it holds unconfirmed local edits.
  if (state.initial && state.text !== "" && state.text !== state.confirmed) return undefined;
  if (remote && remote.updatedAt < state.updatedAt) return undefined;
  return remote?.text ?? "";
}

export function createDraftSync({ text, confirmed, write, onRemote, onError }: {
  text: string;
  confirmed?: string;
  write: (text: string) => Promise<unknown>;
  onRemote: (text: string) => void;
  onError: () => void;
}) {
  const state: MergeState = { text, confirmed, focused: false, dirty: false, pending: false, initial: true, updatedAt: 0 };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queued: string | undefined;
  let revision = 0;
  let writes = Promise.resolve();

  const flush = (): Promise<void> => {
    clearTimeout(timer);
    if (queued === undefined) return writes;
    const value = queued;
    const version = revision;
    queued = undefined;
    writes = writes.then(async () => {
      try {
        await write(value);
        if (version === revision) {
          state.pending = false;
          state.confirmed = value || undefined;
        }
      } catch {
        if (version === revision) queued = value;
        onError();
      }
    });
    return writes;
  };

  return {
    save(value: string) {
      state.text = value;
      state.dirty = true;
      state.pending = true;
      queued = value;
      revision++;
      clearTimeout(timer);
      if (value === "") void flush();
      else timer = setTimeout(() => void flush(), 600);
    },
    focus() { state.focused = true; },
    blur() {
      state.focused = false;
      state.dirty = false;
      return flush();
    },
    flush,
    receive(remote: RemoteDraft) {
      const next = mergeRemoteDraft(state, remote);
      state.initial = false;
      state.updatedAt = Math.max(state.updatedAt, remote?.updatedAt ?? 0);
      if (next !== undefined) {
        state.confirmed = next || undefined;
        // The field now holds Convex's text, not typing, so Convex may still change or clear it.
        state.dirty = false;
        if (next !== state.text) {
          state.text = next;
          onRemote(next);
        }
      }
    },
  };
}
