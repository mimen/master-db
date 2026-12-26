import { isPendingGuid } from "@shared/pending-send";
import type { ChatSummary, ConversationId, Message } from "@shared/types";

/** The date of the newest message shown, or 0. A send still waiting here carries this device's clock, so it doesn't count. */
export function newestShownAt(messages: readonly Pick<Message, "guid" | "dateCreated">[]): number {
  return messages.reduce((newest, message) => (isPendingGuid(message.guid) ? newest : Math.max(newest, message.dateCreated)), 0);
}

type Arrival = Pick<Message, "isFromMe" | "isGroupEvent" | "retracted">;
/** A message someone else sent and that can still be read. */
export const isInbound = (message: Arrival): boolean => !message.isFromMe && !message.isGroupEvent && !message.retracted;

/**
 * Observe new inbound GUIDs once per mounted thread. Opening the thread reads it, so the first page adds nothing, and
 * neither does a fetch filling in messages older than the newest seen, or any message the last read (`readUntil`)
 * already covered: only an arrival after both does.
 */
export function createInboundReadObserver() {
  let chat: ConversationId | null = null;
  let initialized = false;
  let newestSeen = -Infinity;
  const seen = new Set<string>();
  return {
    observe(conversationId: ConversationId, messages: readonly Message[], active: boolean, readUntil = -Infinity): boolean {
      if (chat !== conversationId) {
        chat = conversationId;
        initialized = false;
        newestSeen = -Infinity;
        seen.clear();
      }
      if (!active) return false;
      const inbound = messages.filter(isInbound);
      if (inbound.length === 0) {
        // An active outbound-only page still counts as the opening page so the first reply marks read.
        if (messages.length > 0) initialized = true;
        return false;
      }
      const first = !initialized;
      initialized = true;
      const added = !first && inbound.some((message) => !seen.has(message.guid) && message.dateCreated >= newestSeen && message.dateCreated > readUntil);
      for (const message of inbound) {
        seen.add(message.guid);
        newestSeen = Math.max(newestSeen, message.dateCreated);
      }
      return added;
    },
  };
}

/** Conversation snapshots carry the latest GUID. Old pages and replay stay silent. */
export function createReceiveSoundObserver(now = Date.now()) {
  let initialized = false;
  let liveSince = now;
  const seen = new Set<string>();
  const latestAt = new Map<ConversationId, number>();
  return {
    reconnect(now: number): void {
      // Catch-up messages predate the new live connection, even if unseen.
      liveSince = now;
    },
    observe(chats: readonly Pick<ChatSummary, "conversationId" | "lastMessage">[] | null, now: number, connected = true): string[] {
      if (!chats) return [];
      const received: string[] = [];
      for (const chat of chats) {
        const message = chat.lastMessage;
        if (!message) continue;
        const previousAt = latestAt.get(chat.conversationId) ?? -Infinity;
        // No upper bound: dates come from the Mac's clock, which may run ahead of this device.
        if (initialized && connected && !seen.has(message.guid) && !message.isFromMe &&
          message.dateCreated >= liveSince && message.dateCreated > previousAt) {
          received.push(message.guid);
        }
        seen.add(message.guid);
        latestAt.set(chat.conversationId, Math.max(previousAt, message.dateCreated));
      }
      initialized = true;
      return received;
    },
  };
}
