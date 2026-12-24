import { beginUndoAction, commitUndoAction, runLatestUndo } from "@/lib/action-undo";
const conversationState = () => import("@/lib/conversation-state").then((m) => m.conversationState());
import { runCommand } from "@/lib/convex-commands";
import { newestShownAt } from "@/lib/message-observers";
import { pendRename } from "@/lib/pending-renames";
import { showToast } from "@/lib/toast";
import type { ChatSummary, ConversationId } from "@shared/types";

export function undoLastAction(): boolean {
  return runLatestUndo();
}

/** Shows the new name at once and rolls it back before rejecting when the Mini cannot rename the group. */
export async function renameChat(conversationId: ConversationId, name: string): Promise<void> {
  const pending = pendRename(conversationId, name);
  try {
    await runCommand(conversationId, { kind: "rename", name });
    pending.confirm();
  } catch (error) {
    pending.rollback();
    throw error;
  }
}

export function pinChat(chat: ChatSummary, pinned: boolean): void {
  conversationState().then((state) => state.pin(chat.conversationId, pinned))
    .catch(() => showToast("Couldn't pin the conversation. Try again."));
}

/** Reads the conversation, whose newest message shown is dated `shownUntil`; rejects only if iMessage's read receipt could not be sent. */
export async function readChat(conversationId: ConversationId, shownUntil: number): Promise<void> {
  await (await conversationState()).read(conversationId, shownUntil);
}

export function markChatRead(chat: ChatSummary): void {
  const shownUntil = newestShownAt(chat.lastMessage ? [chat.lastMessage] : []);
  conversationState().then((state) => state.read(chat.conversationId, shownUntil)).catch(() => showToast("Couldn't mark as read. Try again."));
}

export function markChatUnread(chat: ChatSummary, onSuccess?: () => void): void {
  const undoToken = beginUndoAction();
  conversationState().then((state) => state.markUnread(chat.conversationId)).then(() => {
    commitUndoAction(undoToken, () => markChatRead(chat));
    onSuccess?.();
  }).catch(() => showToast("Couldn't mark as unread. Try again."));
}
