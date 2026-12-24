import type { OptimisticLocalStore, OptimisticUpdate } from "convex/browser";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { pendingClientKey } from "@shared/pending-send";
import { commaApi, commaDraftsApi, pendingSendsApi } from "./convex-api";

/**
 * Optimistic updates for Mail's failed-reply actions (Discard and Retry).
 * Convex holds each update until listMessages reflects the server write, and rolls it back if the server refuses.
 */

type Mutation = FunctionReference<"mutation">;

export interface MailSendClient {
  mutation<Ref extends Mutation>(
    ref: Ref,
    args: FunctionArgs<Ref>,
    options?: { optimisticUpdate?: OptimisticUpdate<FunctionArgs<Ref>> },
  ): Promise<FunctionReturnType<Ref>>;
}

function patchMessagePages(
  store: OptimisticLocalStore,
  clientKey: string,
  transform: <T extends { guid: string; sendState?: "queued" | "sending" | "failed" | "notSent" }>(page: T[]) => T[],
): void {
  for (const { args, value } of store.getAllQueries(commaApi.listMessages)) {
    if (!value?.page.some((message) => pendingClientKey(message.guid) === clientKey)) continue;
    store.setQuery(commaApi.listMessages, args, { ...value, page: transform(value.page) });
  }
}

export const optimisticMailSend = {
  cancel: ((store, { clientKey }) => {
    patchMessagePages(store, clientKey, (page) => page.filter((message) => pendingClientKey(message.guid) !== clientKey));
  }) satisfies OptimisticUpdate<FunctionArgs<typeof pendingSendsApi.cancelSend>>,

  retry: ((store, { clientKey }) => {
    patchMessagePages(store, clientKey, (page) =>
      page.map((message) => (pendingClientKey(message.guid) === clientKey ? { ...message, sendState: "queued" as const } : message)),
    );
  }) satisfies OptimisticUpdate<FunctionArgs<typeof pendingSendsApi.retrySend>>,

  clearDraft: ((store, { conversationId }) => {
    if (store.getQuery(commaApi.getDraft, { conversationId }) !== undefined) {
      store.setQuery(commaApi.getDraft, { conversationId }, null);
    }
    const list = store.getQuery(commaApi.listDrafts, {});
    if (list) store.setQuery(commaApi.listDrafts, {}, list.filter((draft) => draft.conversationId !== conversationId));
  }) satisfies OptimisticUpdate<FunctionArgs<typeof commaDraftsApi.clearDraft>>,
};

export function mailSendActionsVia(client: MailSendClient) {
  return {
    cancel(clientKey: string): Promise<void> {
      return client.mutation(pendingSendsApi.cancelSend, { clientKey }, { optimisticUpdate: optimisticMailSend.cancel }).then(() => undefined);
    },
    retry(clientKey: string, retryKey: string): Promise<void> {
      return client.mutation(pendingSendsApi.retrySend, { clientKey, retryKey }, { optimisticUpdate: optimisticMailSend.retry }).then(() => undefined);
    },
  };
}
