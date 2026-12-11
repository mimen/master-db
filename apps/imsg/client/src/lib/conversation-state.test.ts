import { describe, expect, test } from "bun:test";
import type { FunctionReturnType } from "convex/server";

import type { commaApi } from "./convex-api";
import { rowAfter } from "./conversation-state";

type Row = FunctionReturnType<typeof commaApi.listConversations>["page"][number];

const row = (overrides: Partial<Row> = {}): Row => ({
  _id: "conv-1" as Row["_id"], primaryChatGuid: "iMessage;-;+1", displayName: "Alex",
  participants: [{ address: "+1" }], unreadCount: 2,
  lastMessage: { guid: "m1", text: "hi", dateCreated: 100 },
  flags: { unresponded: true, unread: true },
  ...overrides,
});

describe("rowAfter", () => {
  test("a read at or after the last message zeroes the count and the dot, as Convex will", () => {
    const read = rowAfter.read(row(), 100);
    expect(read.unreadCount).toBeUndefined();
    expect(read.flags?.unread).toBeUndefined();
    expect(rowAfter.read(row(), 99), "an older read leaves a later message unread").toMatchObject({ unreadCount: 2, flags: { unread: true } });
  });

  test("a settle on a message that is no longer the last one changes nothing, since Convex will reject it", () => {
    const listed = row();
    expect(rowAfter.settle(listed, "m0")).toBe(listed);
    const settled = rowAfter.settle(listed, "m1");
    expect(settled.flags?.unresponded).toBeUndefined();
    expect(settled.flags?.waiting).toBeUndefined();
  });

  test("an un-settle puts the conversation back where its last message says", () => {
    const settled = row({ flags: { unread: true } });
    expect(rowAfter.unsettle(settled).flags).toEqual({ unresponded: true, unread: true });
    const mine = row({ lastMessage: { ...row().lastMessage!, isFromMe: true }, flags: { unread: true } });
    expect(rowAfter.unsettle(mine).flags).toEqual({ waiting: true, unread: true });
  });

  test("pin and mark unread set their flags", () => {
    expect(rowAfter.pin(row(), true).flags?.pinned).toBe(true);
    expect(rowAfter.markUnread(row({ unreadCount: undefined, flags: { unresponded: true } })).flags?.unread).toBe(true);
  });
});

describe("optimistic", () => {
  test("a settle changes an email thread's row in Mail's list too, before Convex answers", async () => {
    const { getFunctionName } = await import("convex/server");
    const { optimistic } = await import("./conversation-state");
    const pages = new Map<string, { page: Row[]; isDone: boolean; continueCursor: string }>([
      ["comma/queries:listConversations", { page: [row({ _id: "chat-1" as Row["_id"] })], isDone: true, continueCursor: "" }],
      ["comma/queries:listEmailThreads", { page: [row({ _id: "thread-1" as Row["_id"] })], isDone: true, continueCursor: "" }],
    ]);
    type Ref = Parameters<typeof getFunctionName>[0];
    const store = {
      getQuery: () => undefined,
      getAllQueries: (ref: Ref) => {
        const value = pages.get(getFunctionName(ref));
        return value ? [{ args: { paginationOpts: { numItems: 50, cursor: null } }, value }] : [];
      },
      setQuery: (ref: Ref, _args: unknown, value: { page: Row[]; isDone: boolean; continueCursor: string }) => { pages.set(getFunctionName(ref), value); },
    };
    optimistic.settle(store as never, { conversationId: "thread-1" as never, anchor: "m1" });
    expect(pages.get("comma/queries:listEmailThreads")!.page[0]!.flags?.unresponded).toBeUndefined();
    expect(pages.get("comma/queries:listEmailThreads")!.page[0]!.flags?.waiting).toBeUndefined();
    expect(pages.get("comma/queries:listConversations")!.page[0]!.flags?.unresponded, "another conversation is untouched").toBe(true);
  });
});
