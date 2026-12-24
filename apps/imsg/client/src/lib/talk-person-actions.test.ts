import { describe, expect, test } from "bun:test";
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import type { OptimisticLocalStore, OptimisticUpdate } from "convex/browser";
import { talkItemsApi } from "./convex-api";
import { markTalkPersonItemsDoneVia, type TalkPersonClient } from "./talk-person-actions";

type OpenPeople = FunctionReturnType<typeof talkItemsApi.listOpenPeople>;
type TalkItemId = OpenPeople[number]["items"][number]["_id"];

describe("markTalkPersonItemsDoneVia", () => {
  test("removes a person-only item immediately while delayed and restores it on refusal", async () => {
    const id1 = "ti-1" as TalkItemId;
    const id2 = "ti-2" as TalkItemId;
    const initial: OpenPeople = [{
      personId: "p-1" as OpenPeople[number]["personId"],
      displayName: "Erin Williams",
      phone: "+15550109999",
      count: 2,
      due: "2026-08-22",
      why: "First item",
      bots: ["finance", "ops"],
      items: [
        { _id: id1, itemId: "a", bot: "finance", why: "First item", due: "2026-08-22" },
        { _id: id2, itemId: "b", bot: "ops", why: "Second item" },
      ],
    }];

    let visible = initial;
    const pending: { resolve: () => void; reject: (err: Error) => void }[] = [];
    const openPeopleName = getFunctionName(talkItemsApi.listOpenPeople);

    const store = {
      getQuery: (ref: FunctionReference<"query">) => (getFunctionName(ref) === openPeopleName ? visible : undefined),
      setQuery: (ref: FunctionReference<"query">, _args: unknown, value: unknown) => {
        if (getFunctionName(ref) === openPeopleName) visible = value as OpenPeople;
      },
    } as unknown as OptimisticLocalStore;

    const client: TalkPersonClient = {
      mutation<Ref extends FunctionReference<"mutation">>(
        _ref: Ref,
        args: FunctionArgs<Ref>,
        options?: { optimisticUpdate?: OptimisticUpdate<FunctionArgs<Ref>> },
      ) {
        const snapshot = visible;
        options?.optimisticUpdate?.(store, args);
        return new Promise((resolve, reject) => {
          pending.push({
            resolve: () => resolve(null as never),
            reject: (err) => {
              visible = snapshot;
              reject(err);
            },
          });
        });
      },
    };

    // Delayed single item done: updates immediately to the remaining item.
    const firstCall = markTalkPersonItemsDoneVia(client, [id1]);
    expect(visible).toHaveLength(1);
    expect(visible[0]?.count).toBe(1);
    expect(visible[0]?.why).toBe("Second item");
    expect(visible[0]?.bots).toEqual(["ops"]);

    // Refusal rolls back both items.
    pending[0]!.reject(new Error("server refused"));
    await expect(firstCall).rejects.toThrow("server refused");
    expect(visible[0]?.count).toBe(2);

    // Done all drops the person entry immediately.
    const allCall = markTalkPersonItemsDoneVia(client, [id1, id2]);
    expect(visible).toEqual([]);
    pending[1]!.resolve();
    await allCall;
    expect(visible).toEqual([]);
  });
});
