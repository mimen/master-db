/** Web shim for `react-native-worklets`: web has no UI worklet thread, so callbacks run directly. */
export function scheduleOnRN<Args extends unknown[]>(fn: (...args: Args) => void, ...args: Args): void {
  fn(...args);
}
