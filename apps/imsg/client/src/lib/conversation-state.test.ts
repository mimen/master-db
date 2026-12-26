import { describe, expect, test } from "bun:test";
import type { FunctionReturnType } from "convex/server";

import type { commaApi } from "./convex-api";
import { rowAfter } from "./row-after";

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

  test("unsnooze clears snoozedUntil, keeps any follow-up, and restores queue flags", () => {
    const snoozed = rowAfter.snooze(row({ later: { followUp: { at: 500, since: 100, due: false } } }), 900);
    expect(snoozed.later).toEqual({ followUp: { at: 500, since: 100, due: false }, snoozedUntil: 900 });
    expect(snoozed.flags?.unresponded).toBeUndefined();

    const unsnoozed = rowAfter.unsnooze(snoozed);
    expect(unsnoozed.later).toEqual({ followUp: { at: 500, since: 100, due: false } });
    expect(unsnoozed.flags?.unresponded).toBe(true);

    const noFollowUp = rowAfter.unsnooze(rowAfter.snooze(row(), 900));
    expect(noFollowUp.later).toBeUndefined();
    expect(noFollowUp.flags?.unresponded).toBe(true);
  });

  test("followUp sets followUp only when the last message is from me, and clearFollowUp removes it", () => {
    const inbound = row();
    expect(rowAfter.followUp(inbound, 900)).toBe(inbound);

    const mine = row({ lastMessage: { guid: "m1", text: "hi", dateCreated: 100, isFromMe: true } });
    const withFollowUp = rowAfter.followUp(mine, 900);
    expect(withFollowUp.later).toEqual({ followUp: { at: 900, since: 100, due: false } });

    const cleared = rowAfter.clearFollowUp(withFollowUp);
    expect(cleared.later).toBeUndefined();

    const withBoth = rowAfter.snooze(withFollowUp, 800);
    expect(rowAfter.clearFollowUp(withBoth).later).toEqual({ snoozedUntil: 800 });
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

  test("unsnooze, followUp, and clearFollowUp update immediately while delayed and roll back when refused", async () => {
    const { getFunctionName } = await import("convex/server");
    const { conversationStateVia } = await import("./conversation-state");
    const initial = row({
      _id: "chat-1" as Row["_id"],
      lastMessage: { guid: "m1", text: "hi", dateCreated: 100, isFromMe: true },
      flags: { waiting: true },
    });
    let committed = initial;
    let shown = initial;

    type Ref = Parameters<typeof getFunctionName>[0];
    const makeStore = () => ({
      getQuery: () => undefined,
      getAllQueries: (ref: Ref) => getFunctionName(ref) === "comma/queries:listConversations"
        ? [{ args: { paginationOpts: { numItems: 50, cursor: null } }, value: { page: [shown], isDone: true, continueCursor: "" } }]
        : [],
      setQuery: (ref: Ref, _args: unknown, value: { page: Row[] }) => {
        if (getFunctionName(ref) === "comma/queries:listConversations") shown = value.page[0]!;
      },
    });

    let settleCall: { resolve: () => void; reject: (err: Error) => void } | null = null;
    const client = {
      watchQuery: () => { throw new Error("unused"); },
      mutation: async (_ref: unknown, args: unknown, options?: { optimisticUpdate?: (s: unknown, a: unknown) => void }) => {
        options?.optimisticUpdate?.(makeStore(), args);
        try {
          await new Promise<void>((resolve, reject) => { settleCall = { resolve, reject }; });
          committed = shown;
        } catch (err) {
          shown = committed;
          throw err;
        }
        return null;
      },
    };
    const state = conversationStateVia(client as never);

    // Delayed followUp applies immediately before the server resolves.
    const followUpP = state.followUp(initial._id, 999);
    expect(shown.later?.followUp).toEqual({ at: 999, since: 100, due: false });
    settleCall!.resolve();
    await followUpP;

    // Refused clearFollowUp applies immediately, then rolls back on server refusal.
    const clearP = state.clearFollowUp(initial._id);
    expect(shown.later?.followUp).toBeUndefined();
    settleCall!.reject(new Error("refused"));
    await expect(clearP).rejects.toThrow("refused");
    expect(shown.later?.followUp).toEqual({ at: 999, since: 100, due: false });

    // Refused unsnooze applies immediately, then rolls back on server refusal.
    const snoozeP = state.snooze(initial._id, 888);
    settleCall!.resolve();
    await snoozeP;
    expect(shown.later?.snoozedUntil).toBe(888);

    const unsnoozeP = state.unsnooze(initial._id);
    expect(shown.later?.snoozedUntil).toBeUndefined();
    expect(shown.flags?.waiting).toBe(true);
    settleCall!.reject(new Error("refused"));
    await expect(unsnoozeP).rejects.toThrow("refused");
    expect(shown.later?.snoozedUntil).toBe(888);
  });

  test("unsettle patches getConversation and restores an archived email thread into Mail's inbox before Convex answers", async () => {
    const { getFunctionName } = await import("convex/server");
    const { optimistic } = await import("./conversation-state");
    const archivedEmail = row({
      _id: "thread-archived" as Row["_id"],
      platform: "gmail",
      flags: undefined,
      lastMessage: { guid: "m2", text: "See you Saturday", dateCreated: 200 },
    });
    const otherEmail = row({
      _id: "thread-other" as Row["_id"],
      platform: "gmail",
      lastMessage: { guid: "m1", text: "Earlier", dateCreated: 100 },
    });
    let detail: Row | null = archivedEmail;
    // Mail and Today each hold a copy of the list; only patching the first found left the visible one unchanged.
    const lists = new Map([1, 2].map((id) => [id, { page: [otherEmail], isDone: true, continueCursor: "" }]));
    type Ref = Parameters<typeof getFunctionName>[0];
    const store = {
      getQuery: (ref: Ref) => (getFunctionName(ref) === "comma/queries:getConversation" ? detail : undefined),
      getAllQueries: (ref: Ref) =>
        getFunctionName(ref) === "comma/queries:listEmailThreads"
          ? [...lists].map(([id, value]) => ({ args: { paginationOpts: { numItems: 50, cursor: null, id } }, value }))
          : [],
      setQuery: (ref: Ref, args: { paginationOpts?: { id?: number } }, value: unknown) => {
        const name = getFunctionName(ref);
        if (name === "comma/queries:getConversation") detail = value as Row | null;
        if (name === "comma/queries:listEmailThreads") lists.set(args.paginationOpts!.id!, value as { page: Row[]; isDone: boolean; continueCursor: string });
      },
    };
    optimistic.unsettle(store as never, { conversationId: archivedEmail._id });
    expect(detail?.flags?.unresponded).toBe(true);
    for (const list of lists.values()) expect(list.page.map((r) => r._id)).toEqual([archivedEmail._id, otherEmail._id]);
  });
});
