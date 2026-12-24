import type { MailAddress, ReplyMode } from "@shared/email-reply";
import type { ConversationId } from "@shared/types";

import type { ComposerFile, ComposerSource } from "@/components/email-composer";

/** In-memory unsent reply state kept across thread switches so switching emails never discards paragraphs. */
export interface SavedEmailReply {
  readonly mode: ReplyMode;
  readonly replyTo: ComposerSource;
  readonly to: readonly MailAddress[];
  readonly cc: readonly MailAddress[];
  readonly typed: { readonly to: string; readonly cc: string };
  readonly subjectText: string;
  readonly text: string;
  readonly files: readonly ComposerFile[];
  readonly note?: string;
}

const drafts = new Map<ConversationId, SavedEmailReply>();

export function getSavedEmailReply(conversationId: ConversationId): SavedEmailReply | null {
  return drafts.get(conversationId) ?? null;
}

export function setSavedEmailReply(conversationId: ConversationId, draft: SavedEmailReply): void {
  drafts.set(conversationId, draft);
}

export function clearSavedEmailReply(conversationId: ConversationId): void {
  drafts.delete(conversationId);
}
