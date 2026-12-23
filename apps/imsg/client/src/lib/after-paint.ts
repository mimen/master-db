/** Run after the next paint, so a mark covers React's commit and layout. */
export function afterPaint(fn: () => void): void {
  if (typeof requestAnimationFrame === "undefined") return fn();
  requestAnimationFrame(() => setTimeout(fn, 0));
}
