import type { OptimisticUpdate } from "convex/browser";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";

import { talkItemsApi } from "./convex-api";

type MarkDoneRef = typeof talkItemsApi.markDone;
type MarkDoneArgs = FunctionArgs<MarkDoneRef>;
type OpenPerson = FunctionReturnType<typeof talkItemsApi.listOpenPeople>[number];

export interface TalkPersonClient {
  mutation<Ref extends FunctionReference<"mutation">>(
    ref: Ref,
    args: FunctionArgs<Ref>,
    options?: { optimisticUpdate?: OptimisticUpdate<FunctionArgs<Ref>> },
  ): Promise<FunctionReturnType<Ref>>;
}

/**
 * Optimistic Done for person-only talk entries (`listOpenPeople`). Kept in its own module so
 * `talk-person-detail` does not pull `talk-actions` into the shared `__common` chunk.
 */
export const optimisticMarkTalkPersonDone: OptimisticUpdate<MarkDoneArgs> = (store, { ids }) => {
  if (ids.length === 0) return;
  const done = new Set<string>(ids);
  const openPeople = store.getQuery(talkItemsApi.listOpenPeople, {});
  if (!openPeople) return;
  let changed = false;
  const next: OpenPerson[] = openPeople.flatMap((person) => {
    const remaining = person.items.filter((item) => !done.has(item._id));
    if (remaining.length === person.items.length) return [person];
    changed = true;
    if (remaining.length === 0) return [];
    const first = remaining[0]!;
    const bots: string[] = [];
    for (const item of remaining) if (!bots.includes(item.bot)) bots.push(item.bot);
    return [{
      ...person,
      count: remaining.length,
      ...(first.due !== undefined ? { due: first.due } : { due: undefined }),
      why: first.why,
      bots,
      items: remaining,
    }];
  });
  if (changed) store.setQuery(talkItemsApi.listOpenPeople, {}, next);
};

export async function markTalkPersonItemsDoneVia(client: TalkPersonClient, ids: MarkDoneArgs["ids"]): Promise<void> {
  if (ids.length === 0) return;
  await client.mutation(talkItemsApi.markDone, { ids }, { optimisticUpdate: optimisticMarkTalkPersonDone });
}

export function markTalkPersonItemsDone(ids: MarkDoneArgs["ids"]): Promise<void> {
  if (ids.length === 0) return Promise.resolve();
  return import("./identity")
    .then(({ convexClient }) => markTalkPersonItemsDoneVia(convexClient, ids))
    .catch(async (error: unknown) => {
      const { showToast } = await import("./toast");
      showToast("Couldn't mark done. Try again.");
      throw error;
    });
}
