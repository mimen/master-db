/** Web has no software keyboard inset; Metro uses this shim instead of pulling Keyboard into web bundles. */
export const useKeyboardHeight = (): number => 0;

/** Web has no software keyboard; Metro uses this shim instead of pulling Keyboard into web bundles. */
export const useKeyboardVisible = (): boolean => false;
