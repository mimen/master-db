import { computeCounts } from "@shared/chat-state";
import type { ChatSummary, StateCounts, StateFilter, TypeFilter } from "@shared/types";

type ByType<Value> = Map<TypeFilter, Value>;
const ofRow = new WeakMap<ChatSummary, ByType<StateFilter[]>>();
const ofList = new WeakMap<readonly ChatSummary[], ByType<StateCounts>>();

function remembered<Key extends object, Value>(cache: WeakMap<Key, ByType<Value>>, key: Key, type: TypeFilter, make: () => Value): Value {
  let byType = cache.get(key);
  if (!byType) cache.set(key, byType = new Map());
  let value = byType.get(type);
  if (value === undefined) byType.set(type, value = make());
  return value;
}

/** Which views a conversation counts in, worked out once for as long as nothing about it changes. */
const viewsOf = (chat: ChatSummary, type: TypeFilter): StateFilter[] => remembered(ofRow, chat, type, () => {
  const counts = computeCounts([chat], type);
  return (Object.keys(counts) as StateFilter[]).filter((state) => counts[state] > 0);
});

/** `computeCounts`, paying only for the rows that changed since a list was last counted. */
export function listCounts(chats: readonly ChatSummary[], type: TypeFilter): StateCounts {
  return remembered(ofList, chats, type, () => {
    const total = computeCounts([], type);
    for (const chat of chats) for (const state of viewsOf(chat, type)) total[state]++;
    return total;
  });
}
