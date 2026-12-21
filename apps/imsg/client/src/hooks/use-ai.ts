import { useQuery } from "convex/react";
import { createContext, createElement, useContext, useEffect, useMemo, useReducer, type ReactNode } from "react";
import { AGENT_FRESH_MS, agentAvailable as isFresh } from "@/lib/agent-api";
import { aiApi } from "@/lib/ai-api";

/** What the AI process and the agent runner can do right now. */
export interface AiCapabilities {
  readonly suggestions: boolean;
  readonly agentAvailable: boolean;
  /** False until the first aiStatus arrives, so nothing treats "not heard yet" as "down". */
  readonly loaded: boolean;
}

const UNREACHABLE: AiCapabilities = { suggestions: false, agentAvailable: false, loaded: false };
const AiStatusContext = createContext<AiCapabilities>(UNREACHABLE);

/**
 * The one aiStatus subscription. The runner's heartbeat lands here and stops here: readers see a
 * new value only when a capability flips, so the thread and composer do not rerender per beat.
 * Convex never reruns aiStatus as time passes, so one timeout moves `now` to the heartbeat's deadline.
 * `now` is state because React Compiler caches a Date.now() read during render, and a dead runner stayed available.
 */
export function AiStatusProvider({ children }: { readonly children: ReactNode }) {
  const status = useQuery(aiApi.aiStatus, {});
  const heartbeatAt = status?.agentHeartbeatAt ?? null;
  const [now, expire] = useReducer(() => Date.now(), null, () => Date.now());
  const agentAvailable = isFresh(heartbeatAt, now);
  useEffect(() => {
    if (!agentAvailable || heartbeatAt == null) return;
    const timer = setTimeout(expire, heartbeatAt + AGENT_FRESH_MS - Date.now() + 1);
    return () => clearTimeout(timer);
  }, [agentAvailable, heartbeatAt]);
  const suggestions = status?.suggestions ?? false;
  const loaded = status !== undefined;
  const value = useMemo(
    () => ({ suggestions, agentAvailable, loaded }),
    [suggestions, agentAvailable, loaded],
  );
  return createElement(AiStatusContext.Provider, { value }, children);
}

/** Mini capability published by the presence bridge and the agent runner's heartbeat. */
export function useAiStatus(): AiCapabilities {
  return useContext(AiStatusContext);
}
