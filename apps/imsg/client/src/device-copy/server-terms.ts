import type { ConvexReactClient } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { ServerTerms, SideBySide } from "./side-by-side";

const terms = makeFunctionReference<"query", Record<string, never>, ServerTerms>("comma/copy:terms");

/** Keeps the comparison told what the server says about itself, for as long as the page lives. */
export function hearServerTerms(client: Pick<ConvexReactClient, "watchQuery">, sideBySide: Pick<SideBySide, "setServer">): () => void {
  const watch = client.watchQuery(terms, {});
  const heard = () => {
    let said: ServerTerms | undefined;
    try {
      said = watch.localQueryResult();
    } catch {
      // A server from before this function cannot say, and so is not running this page's view code.
      sideBySide.setServer(null);
      return;
    }
    if (said) sideBySide.setServer(said);
  };
  const stop = watch.onUpdate(heard);
  heard();
  return stop;
}
