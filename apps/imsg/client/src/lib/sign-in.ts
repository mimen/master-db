/**
 * Where this page's sign-in stands. Convex refuses a read that comes without one in the same words it has for someone
 * who may not read, so nothing it says counts as a refusal before "answered": a token, or a real no. "unreachable" is
 * neither. Nobody who could say yes or no has been reached.
 */
export type SignIn = "asking" | "unreachable" | "answered";

let state: SignIn = "asking";
const listeners = new Set<() => void>();

export const signIn = {
  state: () => state,
  set(next: SignIn): void {
    if (state === "answered" || state === next) return;
    state = next;
    for (const run of listeners) run();
  },
  subscribe(run: () => void): () => void {
    listeners.add(run);
    return () => { listeners.delete(run); };
  },
};

export function resetSignInForTests(): void {
  state = "asking";
}
