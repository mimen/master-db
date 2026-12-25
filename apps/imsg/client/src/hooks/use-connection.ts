import { useConvex } from "convex/react";
import type { ConnectionState } from "convex/browser";
import { useCallback, useSyncExternalStore } from "react";

/**
 * One yes or no about the connection. Convex's whole connection state changes with every request that starts or ends, and
 * whoever reads that draws again each time, twice for every read.
 */
export function useConnection(is: (state: ConnectionState) => boolean): boolean {
  const convex = useConvex();
  const subscribe = useCallback((run: () => void) => convex.subscribeToConnectionState(run), [convex]);
  const read = () => is(convex.connectionState());
  return useSyncExternalStore(subscribe, read, read);
}
