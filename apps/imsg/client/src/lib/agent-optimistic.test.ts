import { describe, expect, test } from "bun:test";
import type { OptimisticLocalStore, OptimisticUpdate } from "convex/browser";
import { getFunctionName, type FunctionArgs, type FunctionReference } from "convex/server";
import type { GenericId } from "convex/values";
import { agentApi, type AgentChatId, type AgentChatSummary, type AgentItem } from "./agent-api";
import { agentActionsVia, type AgentActionClient } from "./agent-optimistic";

const CONV_ID = "conv-1" as GenericId<"comma_conversations">;
const CHAT_ID = "chat-1" as AgentChatId;

function makeChat(overrides: Partial<AgentChatSummary> = {}): AgentChatSummary {
  return {
    _id: CHAT_ID,
    conversationId: CONV_ID,
    state: "idle",
    model: "claude-sonnet",
    effort: "medium",
    createdAt: 1000,
    updatedAt: 2000,
    title: "Draft reply",
    ...overrides,
  };
}

function makeHarness(initialChat: AgentChatSummary, initialItems: AgentItem[] = []) {
  let chatsFor: AgentChatSummary[] = [initialChat];
  let openChats: AgentChatSummary[] = initialChat.settledAt === undefined ? [initialChat] : [];
  let items: AgentItem[] = initialItems;
  const pending: { resolve: () => void; reject: (err: Error) => void }[] = [];

  const chatsForName = getFunctionName(agentApi.chatsFor);
  const listAgentChatsName = getFunctionName(agentApi.listAgentChats);
  const listItemsName = getFunctionName(agentApi.listItems);

  const store = {
    getAllQueries(ref: FunctionReference<"query">) {
      if (getFunctionName(ref) === chatsForName) return [{ args: { conversationId: CONV_ID }, value: chatsFor }];
      return [];
    },
    getQuery(ref: FunctionReference<"query">) {
      const name = getFunctionName(ref);
      if (name === listAgentChatsName) return openChats;
      if (name === listItemsName) return items;
      return undefined;
    },
    setQuery(ref: FunctionReference<"query">, _args: unknown, value: unknown) {
      const name = getFunctionName(ref);
      if (name === chatsForName) chatsFor = value as AgentChatSummary[];
      if (name === listAgentChatsName) openChats = value as AgentChatSummary[];
      if (name === listItemsName) items = value as AgentItem[];
    },
  } as unknown as OptimisticLocalStore;

  const client: AgentActionClient = {
    mutation<Ref extends FunctionReference<"mutation">>(
      _ref: Ref,
      args: FunctionArgs<Ref>,
      options?: { optimisticUpdate?: OptimisticUpdate<FunctionArgs<Ref>> },
    ) {
      const snap = { chatsFor, openChats, items };
      options?.optimisticUpdate?.(store, args);
      return new Promise((resolve, reject) => {
        pending.push({
          resolve: () => resolve(null as never),
          reject: (err) => {
            chatsFor = snap.chatsFor;
            openChats = snap.openChats;
            items = snap.items;
            reject(err);
          },
        });
      });
    },
  };

  return {
    actions: agentActionsVia(client),
    chatsFor: () => chatsFor,
    openChats: () => openChats,
    items: () => items,
    pending,
  };
}

describe("optimisticAgent", () => {
  test("settle marks the chat settled and drops it from open chats immediately, rolling back on refusal", async () => {
    const h = makeHarness(makeChat());
    const call = h.actions.settle(CHAT_ID);

    expect(h.chatsFor()[0]?.settledAt).toBeTypeOf("number");
    expect(h.openChats()).toHaveLength(0);

    h.pending[0]!.reject(new Error("server refused"));
    await expect(call).rejects.toThrow("server refused");
    expect(h.chatsFor()[0]?.settledAt).toBeUndefined();
    expect(h.openChats()).toHaveLength(1);
  });

  test("reopen clears settledAt and restores open chat immediately, rolling back on refusal", async () => {
    const h = makeHarness(makeChat({ settledAt: 5000 }));
    const call = h.actions.reopen(CHAT_ID);

    expect(h.chatsFor()[0]?.settledAt).toBeUndefined();
    expect(h.openChats().map((c) => c._id)).toEqual([CHAT_ID]);

    h.pending[0]!.reject(new Error("server refused"));
    await expect(call).rejects.toThrow("server refused");
    expect(h.chatsFor()[0]?.settledAt).toBe(5000);
    expect(h.openChats()).toHaveLength(0);
  });

  test("answer resolves a pending question immediately and restores pending on refusal", async () => {
    const questionItem = {
      _id: "item-1" as AgentItem["_id"],
      _creationTime: 1000,
      chatId: CHAT_ID,
      key: "q-1",
      ordinal: 1,
      createdAt: 1000,
      updatedAt: 1000,
      entry: {
        kind: "question",
        requestId: "req-1",
        status: "pending",
        questions: [{ header: "Choice", question: "Send now?", multiSelect: false, options: [{ label: "Yes", description: "Send" }] }],
      },
    } as AgentItem;

    const h = makeHarness(makeChat({ state: "waiting_input" }), [questionItem]);
    const call = h.actions.answer(CHAT_ID, "req-1", { q1: "Yes" });

    const resolved = h.items()[0]!.entry;
    expect(resolved.kind === "question" && resolved.status).toBe("resolved");

    h.pending[0]!.reject(new Error("server refused"));
    await expect(call).rejects.toThrow("server refused");
    const rolledBack = h.items()[0]!.entry;
    expect(rolledBack.kind === "question" && rolledBack.status).toBe("pending");
  });
});
