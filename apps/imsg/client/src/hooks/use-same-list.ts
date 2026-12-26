import { useMemo, useRef } from "react";
import { sameList } from "@/lib/same-rows";

/** The list as it was last handed out, when the new one holds the same rows, so what hangs off it does nothing. */
export function useSameList<List extends readonly unknown[] | null>(next: List): List {
  const last = useRef(next);
  return useMemo(() => last.current = sameList(last.current, next), [next]);
}
