/** What the page and the copy's worker say to each other. */
import type { Act, Answer, CopyStatus, Question } from "./port";

export type ToWorker =
  /** Always first: the key the copy is sealed with. */
  | { type: "key"; key: Uint8Array }
  | { type: "connected"; connected: boolean }
  /** The server's side of a `query`, `watch` or `mutate` the worker asked for. */
  | { type: "value"; id: number; value: unknown }
  | { type: "error"; id: number; message: string }
  | { type: "ask"; id: number; question: Question }
  | { type: "act"; id: number; act: Act }
  | { type: "follow"; id: number; question: Question }
  | { type: "unfollow"; id: number };

export type FromWorker =
  | { type: "query" | "mutate" | "watch_log"; id: number; name: string; args: Record<string, unknown> }
  | { type: "unwatch"; id: number }
  | { type: "status"; status: CopyStatus }
  | { type: "answer"; id: number; answer: Answer }
  | { type: "failed"; id: number; message: string }
  /** A followed list: every row's id in order, and only the rows that changed. */
  | { type: "rows"; id: number; ids: string[]; changed: { _id: string }[]; rest: unknown; complete: boolean }
  /** The copy is erasing itself, and what the page keeps beside it goes too. */
  | { type: "erased" }
  /** The copy can't run here, so nothing should wait for it. */
  | { type: "unavailable"; message: string };

/** Splits an answer that is a list, or holds one, into its rows and the rest. */
export function rowsOf(value: unknown): { rows: { _id: string }[]; rest: unknown } | null {
  if (Array.isArray(value)) return { rows: value as { _id: string }[], rest: null };
  if (value !== null && typeof value === "object" && "rows" in value && Array.isArray(value.rows)) {
    const { rows, ...rest } = value as { rows: { _id: string }[] };
    return { rows, rest };
  }
  return null;
}

/** Puts it back together. */
export const joined = (rows: readonly unknown[], rest: unknown): unknown => rest === null ? rows : { ...(rest as object), rows };
