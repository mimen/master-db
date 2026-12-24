import { describe, expect, test } from "bun:test";
import { getFunctionName, type FunctionReturnType } from "convex/server";
import type { ConversationId } from "@shared/types";
import type { GenericId } from "convex/values";

import type { talkItemsApi } from "./convex-api";
import { markTalkItemsDoneVia } from "./talk-actions";

type Strip = FunctionReturnType<typeof talkItemsApi.forConversation>;
type OpenList = FunctionReturnType<typeof talkItemsApi.listOpen>;
type OpenPeople = FunctionReturnType<typeof talkItemsApi.listOpenPeople>;
type TalkId = GenericId<"comma_talk_items">;

const CONV = "conv-1" as ConversationId;
const PERSON = "person-1" as GenericId<"people">;
const T1 = "talk-1" as TalkId;
const T2 = "talk-2" as TalkId;
const T3 = "talk-3" as TalkId;

function makeHarness() {
  let committed = {
    strip: {
      hasAgentDraft: true,
      items: [
        { _id: T1, bot: "email", itemId: "a", why: "Confirm set times", due: "2026-12-23" },
        { _id: T2, bot: "auf", itemId: "b", why: "Send flyer", due: "2026-12-24" },
      ],
    } as Strip,
    open: [{ conversationId: CONV, count: 2, due: "2026-12-23", why: "Confirm set times", bots: ["email", "auf"] }] as OpenList,
    people: [{
      personId: PERSON,
      displayName: "Maya",
      count: 1,
      due: "2026-12-25",
      why: "Check in",
      bots: ["email"],
      items: [{ _id: T3, bot: "email", itemId: "c", why: "Check in", due: "2026-12-25" }],
    }] as OpenPeople,
  };
  let shown = structuredClone(committed);

  type Ref = Parameters<typeof getFunctionName>[0];
  const store = {
    getQuery: (ref: Ref) => {
      const name = getFunctionName(ref);
      if (name === "comma/talkItems:listOpen") return shown.open;
      if (name === "comma/talkItems:listOpenPeople") return shown.people;
      return undefined;
    },
    getAllQueries: (ref: Ref) => {
      if (getFunctionName(ref) === "comma/talkItems:forConversation") {
        return [{ args: { conversationId: CONV }, value: shown.strip }];
      }
      return [];
    },
    setQuery: (ref: Ref, _args: unknown, value: unknown) => {
      const name = getFunctionName(ref);
      if (name === "comma/talkItems:forConversation") shown.strip = value as Strip;
      if (name === "comma/talkItems:listOpen") shown.open = value as OpenList;
      if (name === "comma/talkItems:listOpenPeople") shown.people = value as OpenPeople;
    },
  };

  let pending: { resolve: () => void; reject: (err: Error) => void } | null = null;
  const client = {
    mutation: async (_ref: unknown, args: unknown, options?: { optimisticUpdate?: (s: unknown, a: unknown) => void }) => {
      options?.optimisticUpdate?.(store, args);
      try {
        await new Promise<void>((resolve, reject) => { pending = { resolve, reject }; });
        committed = structuredClone(shown);
      } catch (err) {
        shown = structuredClone(committed);
        throw err;
      }
      return null;
    },
  };

  return {
    get shown() { return shown; },
    client,
    resolve: () => pending!.resolve(),
    reject: (msg: string) => pending!.reject(new Error(msg)),
  };
}

describe("markTalkItemsDoneVia", () => {
  test("updates conversation strip and To talk to list immediately while delayed", async () => {
    const h = makeHarness();
    const p = markTalkItemsDoneVia(h.client as never, [T1]);
    expect(h.shown.strip.items.map((i) => i._id)).toEqual([T2]);
    expect(h.shown.open).toEqual([{ conversationId: CONV, count: 1, due: "2026-12-24", why: "Send flyer", bots: ["auf"] }]);
    h.resolve();
    await p;
  });

  test("rolls back conversation strip, To talk to list, and person-only entry when the server refuses", async () => {
    const h = makeHarness();
    const p1 = markTalkItemsDoneVia(h.client as never, [T1, T2]);
    expect(h.shown.strip).toEqual({ hasAgentDraft: false, items: [] });
    expect(h.shown.open).toEqual([]);
    h.reject("refused");
    await expect(p1).rejects.toThrow("refused");
    expect(h.shown.strip.items.map((i) => i._id)).toEqual([T1, T2]);
    expect(h.shown.open).toHaveLength(1);

    const p2 = markTalkItemsDoneVia(h.client as never, [T3]);
    expect(h.shown.people).toEqual([]);
    h.reject("refused");
    await expect(p2).rejects.toThrow("refused");
    expect(h.shown.people).toHaveLength(1);
  });
});
