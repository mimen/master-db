import type { OptimisticLocalStore } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import type { commaApi } from "./convex-api";

type List = typeof commaApi.listConversations | typeof commaApi.listEmailThreads;
type Row = FunctionReturnType<typeof commaApi.listConversations>["page"][number];

/**
 * Changes rows of a conversation list in an instant update, and leaves a page alone when none of its rows changed. Convex
 * runs a pending update again with every message from the server, and a page it writes counts as changed even when it
 * says the same. Convex's own helper writes them all, so one read on its way had the whole list read again each time.
 */
export function updateListRows(store: OptimisticLocalStore, list: List, update: (row: Row) => Row): void {
  for (const { args, value } of store.getAllQueries(list)) {
    if (!value) continue;
    const page = value.page.map(update);
    if (page.some((row, index) => row !== value.page[index])) store.setQuery(list, args, { ...value, page });
  }
}
