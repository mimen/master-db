import type { ConvexReactClient } from "convex/react";
import type { ConversationId } from "@shared/types";
import { addCopyOverlay } from "./copy-overlays";
import { copyIsBehind, getCopyLink, onCopyState } from "./copy-start";
import { messageWindow } from "./history-api";
import { isInbound } from "./message-observers";
import { rowAfter } from "./row-after";

/**
 * Reads made while the screen shows a device copy that is behind the server. A read covers everything the server holds
 * when it lands, so sent from here it would also cover messages nobody saw. It waits instead, shown on this device only,
 * until the copy has caught up. If nothing came in after the newest message shown, it is sent. If something did, it is
 * dropped and the conversation shows as unread; a thread still open reads the new message itself. Quitting first loses
 * the read, which leaves the conversation unread.
 */

export type HeldReadClient = Pick<ConvexReactClient, "watchQuery" | "connectionState" | "subscribeToConnectionState">;

const held = new Map<ConversationId, { shownUntil: number; drop: () => void }>();

/** Lets go of a read that has not been sent. */
export function dropHeldRead(conversationId: ConversationId): void {
  held.get(conversationId)?.drop();
}

/** The browser can say the network is gone while the connection lives on, and then nothing else changes when it is back. */
function onNetworkBack(run: () => void): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return () => undefined;
  window.addEventListener("online", run);
  return () => window.removeEventListener("online", run);
}

/** Settles as `send` does, or resolves when the read is dropped. `shownUntil` is the date of the newest message shown. */
export function holdRead(client: HeldReadClient, conversationId: ConversationId, shownUntil: number, send: (at: number) => Promise<void>): Promise<void> {
  const until = Math.max(shownUntil, held.get(conversationId)?.shownUntil ?? 0);
  dropHeldRead(conversationId);
  const askedAt = Date.now();
  return new Promise((resolve) => {
    // Live, so the answer is there by the time the copy has caught up and the row never shows as unread in between.
    const after = client.watchQuery(messageWindow, { conversationId, after: until });
    /** Undefined until the server has answered. A failed answer counts as something new, which keeps the unread mark. */
    const somethingNew = (): boolean | undefined => {
      try {
        return after.localQueryResult()?.some(isInbound);
      } catch {
        return true;
      }
    };
    let done = false;
    const settle = () => {
      if (done || copyIsBehind(client)) return;
      // It turned out this device has no copy, so the screen showed what the server had said all along.
      const noCopy = getCopyLink() === null;
      const unseen = noCopy ? false : somethingNew();
      if (unseen === undefined) return;
      done = true;
      // Convex clears the unread count only for a read at or after the conversation's last event, which need not be a
      // message shown, so the read carries the time it is sent, like any other.
      if (!unseen) resolve(send(noCopy ? askedAt : Date.now()));
      drop();
    };
    const stops = [
      addCopyOverlay(conversationId, (row) => rowAfter.read(row, until)),
      after.onUpdate(settle),
      onCopyState(settle),
      client.subscribeToConnectionState(settle),
      onNetworkBack(settle),
    ];
    const drop = () => {
      done = true;
      held.delete(conversationId);
      for (const stop of stops) stop();
      resolve();
    };
    held.set(conversationId, { shownUntil: until, drop });
  });
}
