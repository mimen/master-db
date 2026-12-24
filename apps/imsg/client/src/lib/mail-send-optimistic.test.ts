import { describe, expect, test } from "bun:test";
import type { OptimisticLocalStore, OptimisticUpdate } from "convex/browser";
import type { FunctionArgs, FunctionReference } from "convex/server";
import type { GenericId } from "convex/values";
import { pendingGuid } from "@shared/pending-send";
import { commaApi, pendingSendsApi } from "./convex-api";
import { mailSendActionsVia, type MailSendClient } from "./mail-send-optimistic";

interface FakePage {
  page: { guid: string; text: string; sendState?: "queued" | "sending" | "failed" | "notSent" }[];
  isDone: boolean;
  continueCursor: string;
}

function makeHarness(initial: FakePage) {
  const queryArgs = { conversationId: "conv-mail" as GenericId<"comma_conversations">, paginationOpts: { numItems: 25, cursor: null } };
  let committed: FakePage = initial;
  let visible: FakePage = initial;
  const pending: { resolve: () => void; reject: (err: Error) => void; rollback: () => void }[] = [];

  const store = {
    getAllQueries(ref: unknown) {
      return ref === commaApi.listMessages ? [{ args: queryArgs, value: visible }] : [];
    },
    getQuery: () => undefined,
    setQuery(ref: unknown, _args: unknown, value: unknown) {
      if (ref === commaApi.listMessages) visible = value as FakePage;
    },
  } as unknown as OptimisticLocalStore;

  const client: MailSendClient = {
    mutation<Ref extends FunctionReference<"mutation">>(
      ref: Ref,
      args: FunctionArgs<Ref>,
      options?: { optimisticUpdate?: OptimisticUpdate<FunctionArgs<Ref>> },
    ) {
      const snapshot = visible;
      options?.optimisticUpdate?.(store, args);
      return new Promise((resolve, reject) => {
        pending.push({
          resolve: () => {
            committed = visible;
            resolve(null as never);
          },
          reject: (err) => {
            visible = snapshot;
            committed = snapshot;
            reject(err);
          },
          rollback: () => {
            visible = snapshot;
          },
        });
      });
    },
  };

  return {
    actions: mailSendActionsVia(client),
    messages: () => visible.page,
    committed: () => committed.page,
    pending,
    ref: { cancel: pendingSendsApi.cancelSend, retry: pendingSendsApi.retrySend },
  };
}

describe("optimisticMailSend", () => {
  test("discard removes the failed reply before the server answers and restores it on refusal", async () => {
    const clientKey = "send-mail-1";
    const h = makeHarness({
      page: [
        { guid: "gmail-1", text: "Hello" },
        { guid: pendingGuid(clientKey), text: "Draft reply", sendState: "failed" },
      ],
      isDone: true,
      continueCursor: "",
    });

    const call = h.actions.cancel(clientKey);
    expect(h.messages().map((m) => m.guid)).toEqual(["gmail-1"]);

    h.pending[0]!.reject(new Error("server refused"));
    await expect(call).rejects.toThrow("server refused");
    expect(h.messages().map((m) => m.guid)).toEqual(["gmail-1", pendingGuid(clientKey)]);
  });

  test("retry flips failed reply to queued before the server answers and restores failed on refusal", async () => {
    const clientKey = "send-mail-2";
    const h = makeHarness({
      page: [{ guid: pendingGuid(clientKey), text: "Try again", sendState: "failed" }],
      isDone: true,
      continueCursor: "",
    });

    const call = h.actions.retry(clientKey, "retry-1");
    expect(h.messages()[0]?.sendState).toBe("queued");

    h.pending[0]!.reject(new Error("server refused"));
    await expect(call).rejects.toThrow("server refused");
    expect(h.messages()[0]?.sendState).toBe("failed");

    const second = h.actions.retry(clientKey, "retry-2");
    expect(h.messages()[0]?.sendState).toBe("queued");
    h.pending[1]!.resolve();
    await second;
    expect(h.committed()[0]?.sendState).toBe("queued");
  });
});
