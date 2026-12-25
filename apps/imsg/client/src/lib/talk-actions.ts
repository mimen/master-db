import type { OptimisticUpdate } from "convex/browser";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";

import { talkItemsApi } from "./convex-api";

type MarkDoneRef = typeof talkItemsApi.markDone;
type MarkDoneArgs = FunctionArgs<MarkDoneRef>;
type TalkItem = FunctionReturnType<typeof talkItemsApi.forConversation>["items"][number];

export interface TalkMutationClient {
  mutation<Ref extends FunctionReference<"mutation">>(
    ref: Ref,
    args: FunctionArgs<Ref>,
    options?: { optimisticUpdate?: OptimisticUpdate<FunctionArgs<Ref>> },
  ): Promise<FunctionReturnType<Ref>>;
}

function summarize(items: readonly TalkItem[]) {
  const first = items[0]!;
  const bots: string[] = [];
  for (const item of items) {
    if (!bots.includes(item.bot)) bots.push(item.bot);
  }
  return {
    count: items.length,
    ...(first.due !== undefined ? { due: first.due } : {}),
    why: first.why,
    bots,
  };
}

/**
 * Removes completed talk items from the open strip, the sidebar's To talk to list, and
 * person-only talk entries on the frame of the click. Convex keeps the update until the
 * mutation lands, or drops it automatically if the server refuses.
 */
export const optimisticMarkTalkDone: OptimisticUpdate<MarkDoneArgs> = (store, { ids }) => {
  if (ids.length === 0) return;
  const done = new Set<string>(ids);
  const affectedConversations = new Map<string, TalkItem[]>();

  for (const { args, value } of store.getAllQueries(talkItemsApi.forConversation)) {
    if (!value) continue;
    const remaining = value.items.filter((item) => !done.has(item._id));
    if (remaining.length === value.items.length) continue;
    store.setQuery(talkItemsApi.forConversation, args, {
      hasAgentDraft: remaining.length > 0 && value.hasAgentDraft,
      items: remaining,
    });
    affectedConversations.set(args.conversationId, remaining);
  }

  if (affectedConversations.size > 0) {
    const open = store.getQuery(talkItemsApi.listOpen, {});
    if (open) {
      const next = open.flatMap((entry) => {
        const remaining = affectedConversations.get(entry.conversationId);
        if (remaining === undefined) return [entry];
        if (remaining.length === 0) return [];
        return [{ conversationId: entry.conversationId, ...summarize(remaining) }];
      });
      store.setQuery(talkItemsApi.listOpen, {}, next);
    }
  }

  const openPeople = store.getQuery(talkItemsApi.listOpenPeople, {});
  if (openPeople) {
    let changed = false;
    const next = openPeople.flatMap((person) => {
      const remaining = person.items.filter((item) => !done.has(item._id));
      if (remaining.length === person.items.length) return [person];
      changed = true;
      if (remaining.length === 0) return [];
      const { due: _due, ...rest } = person;
      return [{ ...rest, ...summarize(remaining), items: remaining }];
    });
    if (changed) store.setQuery(talkItemsApi.listOpenPeople, {}, next);
  }
};

export async function markTalkItemsDoneVia(client: TalkMutationClient, ids: MarkDoneArgs["ids"]): Promise<void> {
  if (ids.length === 0) return;
  await client.mutation(talkItemsApi.markDone, { ids }, { optimisticUpdate: optimisticMarkTalkDone });
}

export function markTalkItemsDone(ids: MarkDoneArgs["ids"]): Promise<void> {
  if (ids.length === 0) return Promise.resolve();
  return import("./identity")
    .then(({ convexClient }) => markTalkItemsDoneVia(convexClient, ids))
    .catch(async (error: unknown) => {
      const { showToast } = await import("./toast");
      showToast("Couldn't mark done. Try again.");
      throw error;
    });
}
