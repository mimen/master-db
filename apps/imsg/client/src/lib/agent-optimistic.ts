import type { OptimisticLocalStore, OptimisticUpdate } from "convex/browser";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { agentApi, type AgentChatId, type AgentChatSummary } from "./agent-api";

/**
 * Optimistic updates for the agent pane's Convex-owned mutations: settle, reopen, and answering a pending question.
 * Stop is intentionally not faked as stopped because the Mini runner owns stopping the live turn.
 */

type Mutation = FunctionReference<"mutation">;

export interface AgentActionClient {
  mutation<Ref extends Mutation>(
    ref: Ref,
    args: FunctionArgs<Ref>,
    options?: { optimisticUpdate?: OptimisticUpdate<FunctionArgs<Ref>> },
  ): Promise<FunctionReturnType<Ref>>;
}

function patchChatsFor(
  store: OptimisticLocalStore,
  chatId: AgentChatId,
  update: (chat: AgentChatSummary) => AgentChatSummary,
): AgentChatSummary | null {
  let matched: AgentChatSummary | null = null;
  for (const { args, value } of store.getAllQueries(agentApi.chatsFor)) {
    if (!value?.some((chat) => chat._id === chatId)) continue;
    store.setQuery(
      agentApi.chatsFor,
      args,
      value.map((chat) => {
        if (chat._id !== chatId) return chat;
        matched = update(chat);
        return matched;
      }),
    );
  }
  return matched;
}

export const optimisticAgent = {
  settle: ((store, { chatId }) => {
    const now = Date.now();
    patchChatsFor(store, chatId, (chat) => ({ ...chat, settledAt: now }));
    const open = store.getQuery(agentApi.listAgentChats, {});
    if (open?.some((chat) => chat._id === chatId)) {
      store.setQuery(agentApi.listAgentChats, {}, open.filter((chat) => chat._id !== chatId));
    }
    const items = store.getQuery(agentApi.listItems, { chatId });
    if (items?.some((item) => item.entry.kind === "question" && item.entry.status === "pending")) {
      store.setQuery(
        agentApi.listItems,
        { chatId },
        items.map((item) =>
          item.entry.kind === "question" && item.entry.status === "pending"
            ? { ...item, entry: { ...item.entry, status: "cancelled" as const }, updatedAt: now }
            : item,
        ),
      );
    }
  }) satisfies OptimisticUpdate<FunctionArgs<typeof agentApi.settle>>,

  reopen: ((store, { chatId }) => {
    const reopened = patchChatsFor(store, chatId, ({ settledAt: _dropped, ...rest }) => rest);
    const open = store.getQuery(agentApi.listAgentChats, {});
    if (open && reopened && !open.some((chat) => chat._id === chatId)) {
      store.setQuery(
        agentApi.listAgentChats,
        {},
        [...open, reopened].sort((a, b) => b.updatedAt - a.updatedAt),
      );
    }
  }) satisfies OptimisticUpdate<FunctionArgs<typeof agentApi.reopen>>,

  answer: ((store, { chatId, requestId, answers }) => {
    const items = store.getQuery(agentApi.listItems, { chatId });
    if (!items) return;
    const now = Date.now();
    let changed = false;
    const next = items.map((item) => {
      if (item.entry.kind !== "question" || item.entry.requestId !== requestId || item.entry.status !== "pending") return item;
      changed = true;
      return { ...item, entry: { ...item.entry, status: "resolved" as const, answers }, updatedAt: now };
    });
    if (changed) store.setQuery(agentApi.listItems, { chatId }, next);
  }) satisfies OptimisticUpdate<FunctionArgs<typeof agentApi.answer>>,
};

export function agentActionsVia(client: AgentActionClient) {
  return {
    settle(chatId: AgentChatId): Promise<null> {
      return client.mutation(agentApi.settle, { chatId }, { optimisticUpdate: optimisticAgent.settle });
    },
    reopen(chatId: AgentChatId): Promise<null> {
      return client.mutation(agentApi.reopen, { chatId }, { optimisticUpdate: optimisticAgent.reopen });
    },
    answer(chatId: AgentChatId, requestId: string, answers: FunctionArgs<typeof agentApi.answer>["answers"]): Promise<null> {
      return client.mutation(agentApi.answer, { chatId, requestId, answers }, { optimisticUpdate: optimisticAgent.answer });
    },
  };
}
