import { useEffect, useEffectEvent } from "react";

import type { ChatSummary, ConversationId } from "@shared/types";

import type { ConversationListViewport } from "./use-conversation-list-viewport";
import type { ConversationSearchController } from "./use-conversation-search";

import {
  neighborAfterRemoval,
  nextNavigationTarget,
  type InboxModel,
} from "@/lib/inbox-model";
import { registerListAdapter, requestFocus } from "@/lib/keyboard/controller";

/**
 * Wires the conversation list into the keyboard system: registers the glide
 * ListAdapter (navigation follows the rendered order). Keyboard code never
 * touches list refs directly; it picks targets from `model.navigationEntries`
 * and asks the right viewport to reveal them.
 */
export function useConversationListKeyboard(args: {
  /** Adapter registration is desktop-only. */
  readonly enabled: boolean;
  readonly model: InboxModel;
  readonly selectedId: ConversationId | undefined;
  readonly viewport: ConversationListViewport;
  readonly search: ConversationSearchController;
  readonly onOpenChat: (chat: ChatSummary) => void;
  /** REQUIRED: glide moves must never fall back to opening (marking read). */
  readonly onPreviewChat: (chat: ChatSummary) => void;
}): void {
  const { enabled, model, selectedId, viewport, search, onOpenChat, onPreviewChat } = args;

  const move = useEffectEvent((delta: -1 | 1) => {
    const target = nextNavigationTarget(model.navigationEntries, selectedId, delta);
    if (!target || target.chat.conversationId === selectedId) return;
    onPreviewChat(target.chat);
    viewport.revealEntry(target, delta);
  });

  const activate = useEffectEvent(() => {
    const target =
      model.navigationEntries.find((e) => e.chat.conversationId === selectedId) ??
      model.navigationEntries[0];
    if (target) onOpenChat(target.chat);
  });

  const focusSearch = useEffectEvent(() => {
    // The field is the list header on desktop — reveal it, then focus via
    // the registry (pending-focus handles a not-yet-mounted field; no
    // timer-based sequencing).
    viewport.scrollToTop();
    requestFocus("list-search");
  });

  const clearSearch = useEffectEvent(() => search.clear());

  const selectNeighborOf = useEffectEvent((conversationId: ConversationId) => {
    // Runs synchronously after the removal action, before re-render — so
    // the current model still contains `conversationId` and its neighbors.
    const neighbor = neighborAfterRemoval(model.navigationEntries, conversationId);
    if (neighbor) onPreviewChat(neighbor.chat);
  });

  useEffect(() => {
    if (!enabled) return;
    return registerListAdapter({
      move,
      activate,
      focusSearch,
      clearSearch,
      selectNeighborOf,
    });
  }, [enabled]);
}
