import { useConvex, useConvexAuth, usePaginatedQuery, useQuery } from "convex/react";
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { todayWindow } from "@shared/today";
import type { ChatSummary } from "@shared/types";
import { conversationToChat, type ConvexConversation } from "@/lib/convex-adapters";
import { commaApi, todayApi } from "@/lib/convex-api";
import { inLens, regularSenders } from "@/lib/mail-lens";
import { sharedBy } from "@/lib/same-rows";
import { toTodayView, type TodayMode, type TodayView } from "@/lib/today";
import { useSameList } from "./use-same-list";

interface TodayContextValue {
  day: string;
  dayStart: number;
  /** undefined while loading; null before today's first build was requested. */
  view: TodayView | null | undefined;
  /** Update continues the model session; fresh starts a new one. */
  request: (mode: TodayMode) => Promise<void>;
  /** The Mail workspace's People lens, which Today ranks beside the Messages directory. */
  mail: readonly ChatSummary[];
  /** The mailing lists whose images load without asking, read off the same inbox threads. */
  regularSenders: ReadonlySet<string>;
}

const TodayContext = createContext<TodayContextValue | null>(null);

/** The LA day, moved forward at its midnight: a live query never reruns because time passed. */
function useTodayWindow() {
  const [current, setCurrent] = useState(() => todayWindow(Date.now()));
  useEffect(() => {
    // A day is 23 to 25 hours long, so 30 hours past midnight always lands in the next one.
    const next = todayWindow(current.start + 30 * 3_600_000).start;
    const timer = setTimeout(() => setCurrent(todayWindow(Date.now())), Math.max(1_000, next - Date.now()));
    return () => clearTimeout(timer);
  }, [current.start]);
  return current;
}

export function TodayProvider({ children }: { readonly children: ReactNode }) {
  const { day, start } = useTodayWindow();
  const row = useQuery(todayApi.get, { day });
  const view = useMemo(() => (row === undefined ? undefined : toTodayView(row)), [row]);
  const convex = useConvex();
  // Idempotent while a build is queued or running, so a double press is harmless.
  const request = useCallback(async (mode: TodayMode) => { await convex.mutation(todayApi.requestBuild, { day, dayStart: start, mode }); }, [convex, day, start]);
  const { mail, regular } = useTodayMail();
  const value = useMemo(() => ({ day, dayStart: start, view, request, mail, regularSenders: regular }), [day, start, view, request, mail, regular]);
  return createElement(TodayContext.Provider, { value }, children);
}

// ponytail: the newest 50 inbox threads, as the Mail list starts; a People thread past them stays in Mail until it is newer.
function useTodayMail(): { mail: readonly ChatSummary[]; regular: ReadonlySet<string> } {
  const { isAuthenticated } = useConvexAuth();
  const { results } = usePaginatedQuery(commaApi.listEmailThreads, isAuthenticated ? {} : "skip", { initialNumItems: 50 });
  // While a read is on its way, Convex hands these threads over anew with every answer to anything. What still says the
  // same stays the same object: the list pane and the composer hang off this, and drew again for each one.
  const [summaryOf] = useState(() => sharedBy((row: ConvexConversation) => row._id, conversationToChat));
  const mail = useSameList(useMemo(() => results.filter((row) => inLens(row, "people")).map(summaryOf), [results, summaryOf]));
  const senders = useSameList(useMemo(() => [...regularSenders(results)].sort(), [results]));
  return { mail, regular: useMemo(() => new Set(senders), [senders]) };
}

const OUTSIDE: TodayContextValue = { day: "", dayStart: 0, view: undefined, request: async () => undefined, mail: [], regularSenders: new Set() };

export function useToday(): TodayContextValue {
  return useContext(TodayContext) ?? OUTSIDE;
}
