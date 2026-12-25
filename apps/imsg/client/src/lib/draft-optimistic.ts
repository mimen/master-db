import type { OptimisticUpdate } from "convex/browser";
import type { FunctionArgs } from "convex/server";

import { commaApi, type commaDraftsApi } from "./convex-api";

/**
 * Optimistic updates for Convex draft mutations (saving the composer's text, removing a drafted
 * attachment or clearing an email draft). Mirrors convex/comma/drafts.ts so the UI updates in the
 * frame of the click and rolls back automatically if Convex refuses the mutation.
 */
export const optimisticDraft = {
  /**
   * Until Convex shows this save, its answers still hold the draft from before it. Drawn over them, the text of a
   * message just sent can't come back from one of those. A first draft has no row yet, so there is nothing to draw over.
   */
  save: ((store, { conversationId, text }) => {
    const draft = store.getQuery(commaApi.getDraft, { conversationId });
    if (!draft) return;
    store.setQuery(commaApi.getDraft, { conversationId }, text || draft.attachments?.length ? { ...draft, text } : null);
  }) satisfies OptimisticUpdate<FunctionArgs<typeof commaDraftsApi.setDraft>>,

  removeAttachment: ((store, { conversationId, storageId }) => {
    const draft = store.getQuery(commaApi.getDraft, { conversationId });
    if (!draft?.attachments) return;
    const attachments = draft.attachments.filter((attachment) => attachment.storageId !== storageId);
    if (!draft.text && attachments.length === 0) {
      store.setQuery(commaApi.getDraft, { conversationId }, null);
      const list = store.getQuery(commaApi.listDrafts, {});
      if (list) store.setQuery(commaApi.listDrafts, {}, list.filter((row) => row.conversationId !== conversationId));
    } else {
      store.setQuery(commaApi.getDraft, { conversationId }, { ...draft, attachments });
    }
  }) satisfies OptimisticUpdate<FunctionArgs<typeof commaDraftsApi.removeDraftAttachment>>,

  clear: ((store, { conversationId }) => {
    if (store.getQuery(commaApi.getDraft, { conversationId }) !== undefined) {
      store.setQuery(commaApi.getDraft, { conversationId }, null);
    }
    const list = store.getQuery(commaApi.listDrafts, {});
    if (list) store.setQuery(commaApi.listDrafts, {}, list.filter((row) => row.conversationId !== conversationId));
  }) satisfies OptimisticUpdate<FunctionArgs<typeof commaDraftsApi.clearDraft>>,
};
