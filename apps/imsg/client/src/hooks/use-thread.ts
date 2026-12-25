import { useCallback, useRef, useState } from "react";
import type { ChatSummary, ConversationId } from "@shared/types";
import { sameValue } from "@/lib/same-rows";
import { useConversation } from "./use-chat-directory";
import { type JumpTarget, useMessages } from "./use-messages";
import { useThreadReads } from "./use-thread-reads";

/** What an open thread draws from its conversation's row. Reading it, a draft or a new message changes none of this. */
const threadChat = ({ conversationId, route, displayName, kind, isGroup, participants }: ChatSummary) =>
  ({ conversationId, route, displayName, kind, isGroup, participants });

/** The same function for as long as the component is there, calling the newest one. */
function useLatest(run: () => void): () => void {
  const latest = useRef(run);
  latest.current = run;
  return useCallback(() => latest.current(), []);
}

/** `next`, or the object it was last time while both say the same. */
function useKept<Value>(next: Value): Value {
  const last = useRef(next);
  if (!sameValue(last.current, next)) last.current = next;
  return last.current;
}

interface OpenThread {
  conversationId: ConversationId;
  jumpTarget?: JumpTarget | null;
  previewOnly?: boolean;
  headerChat?: ChatSummary | null;
}

/**
 * An open thread, from the device copy and the server at once, and its read. Everything it returns stays the object it was
 * until something the thread shows has changed, so a body behind a memo is not drawn again for its own read, nor for a
 * server that says what the copy did.
 */
export function useThread({ conversationId, jumpTarget = null, previewOnly = false, headerChat = null }: OpenThread) {
  const conversation = useConversation(conversationId);
  const { newestMessages, loadOlder, loadNewer, ...rest } = useMessages(conversationId, jumpTarget);
  // Where the unread run began, as the conversation stood when it opened: the read below zeroes the live count, and
  // with it the divider and the scroll to the oldest unread message.
  const [opened, setOpened] = useState<{ conversationId: ConversationId; firstUnreadAt: number | null; unreadCount: number } | null>(null);
  if (conversation !== undefined && opened?.conversationId !== conversationId) {
    setOpened({ conversationId, firstUnreadAt: conversation?.firstUnreadAt ?? null, unreadCount: conversation?.unreadCount ?? 0 });
  }
  useThreadReads({
    conversationId, exists: conversation !== undefined && conversation !== null, listed: conversation?.lastMessage ?? null, messages: rest.messages, newestMessages, previewOnly,
  });
  return {
    conversation: useKept(conversation && threadChat(conversation)),
    headerChat: useKept(headerChat && threadChat(headerChat)),
    opened: opened?.conversationId === conversationId ? opened : null,
    thread: useKept({ ...rest, loadOlder: useLatest(loadOlder), loadNewer: useLatest(loadNewer) }),
  };
}
