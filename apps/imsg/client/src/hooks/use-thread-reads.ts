import { useConvex } from "convex/react";
import { useEffect, useRef } from "react";
import type { ConversationId, Message } from "@shared/types";
import { readChat } from "@/lib/chat-actions";
import { copyIsBehind, copyIsLoading } from "@/lib/copy-start";
import { createInboundReadObserver, isInbound, newestShownAt } from "@/lib/message-observers";

interface ThreadReads {
  conversationId: ConversationId;
  /** Only a conversation that exists is read; a deep link to one that does not reads nothing. */
  exists: boolean;
  /** The conversation's newest message, as the conversation list has it. */
  listed: Pick<Message, "guid" | "dateCreated"> | null;
  messages: readonly Message[];
  newestMessages: readonly Message[];
  /** Preview (glide-mode j/k) must not mark read; activation ("reply") does. */
  previewOnly: boolean;
}

/** Reads a thread as it opens, and again for every message that arrives while it is open. */
export function useThreadReads({ conversationId, exists, listed, messages, newestMessages, previewOnly }: ThreadReads): void {
  const convex = useConvex();
  const observer = useRef(createInboundReadObserver());
  // A read covers every message Convex holds when it lands, and none that comes in later, even one sent before the read.
  // Of those, this device knows the ones on screen and the newest in the list, which a thread opened again may not show
  // for a moment. `held`: the device copy was behind, and the read covers only what was on screen.
  const lastRead = useRef({ until: 0, held: false });
  const openedReadId = useRef<ConversationId | null>(null);
  const listedUntil = listed ? newestShownAt([listed]) : 0;
  useEffect(() => {
    if (!exists || previewOnly) return;
    const shown = [...messages, ...newestMessages];
    const shownUntil = newestShownAt(shown);
    const behind = copyIsBehind(convex);
    const read = () => {
      lastRead.current = { until: behind ? shownUntil : Math.max(shownUntil, listedUntil), held: behind };
      readChat(conversationId, shownUntil).catch(() => undefined);
    };
    if (openedReadId.current !== conversationId) {
      // Nothing is on screen yet, and what comes first may be a copy that is behind; the messages run this again.
      if (shownUntil === 0 && (behind || copyIsLoading())) return;
      openedReadId.current = conversationId;
      read();
    }
    // Opened before anything was on screen: that read covered what comes first.
    if (lastRead.current.until === 0) lastRead.current.until = shownUntil;
    const arrived = observer.current.observe(conversationId, shown, true, lastRead.current.until);
    // The observer lets a first page pass, because opening reads it. A held read covered less than that.
    const { until, held } = lastRead.current;
    if (arrived || (held && shown.some((message) => isInbound(message) && message.dateCreated > until))) read();
  }, [conversationId, convex, exists, listedUntil, messages, newestMessages, previewOnly]);
}
