/** Structural equality over Convex values, ignoring object key order. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = (o: object) => Object.keys(o).filter((k) => (o as Record<string, unknown>)[k] !== undefined);
  const ka = keys(a), kb = keys(b);
  return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Whether patching `fields` onto `existing` would leave it as it is. An undefined field matches an absent one. */
export function sameFields<T extends object>(existing: T, fields: Partial<T>): boolean {
  return Object.entries(fields).every(([key, value]) => sameValue(existing[key as keyof T], value));
}
