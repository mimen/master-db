import { describe, expect, test } from "bun:test";
import type { ChatSummary, ConversationId } from "@shared/types";
import { joining, namingOf, sameList, sameValue, sharedBy } from "./same-rows";

const chat = (id: string, more: Partial<ChatSummary> = {}): ChatSummary => ({
  conversationId: id as ConversationId, route: { platform: "imessage", accountId: null, imessage: { chatGuid: `iMessage;-;${id}` } }, displayName: id, kind: "dm", isGroup: false, known: true,
  isSpam: false, participants: [{ address: id, name: id }], unreadCount: 1, lastMessage: { guid: `m-${id}`, text: "hi", dateCreated: 1, isFromMe: false, senderName: null, hasAttachments: false },
  flags: { unresponded: true, waiting: false, unread: true, mutedUnresponded: false, pinned: false }, ...more,
});

test("sameValue compares what values say, whatever order the fields are in", () => {
  expect(sameValue({ a: 1, b: [{ c: null }] }, { b: [{ c: null }], a: 1 })).toBe(true);
  expect(sameValue([], [])).toBe(true);
  for (const [a, b] of [[{ a: 1 }, { a: 2 }], [{ a: 1 }, { b: 1 }], [{ a: undefined }, { b: 1 }], [{ a: 1 }, { a: 1, b: 1 }], [[1, 2], [2, 1]], [[1], [1, 2]], [null, {}], [undefined, null], ["1", 1], [() => 1, () => 1]]) {
    expect(sameValue(a, b), JSON.stringify([a, b])).toBe(false);
    expect(sameValue(b, a), JSON.stringify([b, a])).toBe(false);
  }
});

test("sameList keeps the last list only while it holds the same rows in the same order", () => {
  const [a, b] = [chat("a"), chat("b")];
  const last = [a, b];
  expect(sameList(last, [a, b])).toBe(last);
  for (const next of [[b, a], [a], [a, b, chat("c")], [a, chat("b")]]) expect(sameList(last, next)).toBe(next);
  expect(sameList<ChatSummary[] | null>(last, null)).toBeNull();
  expect(sameList<ChatSummary[] | null>(null, last)).toBe(last);
});

describe("sharedBy", () => {
  type Row = { _id: string; count: number; ignored?: number };
  const shared = () => {
    let made = 0;
    return { of: sharedBy((row: Row) => row._id, ({ _id, count }) => { made++; return { _id, count }; }), made: () => made };
  };

  test("two rows that say the same are one object, and a row is made only once", () => {
    const { of, made } = shared();
    const row = { _id: "a", count: 1 };
    const first = of(row);
    expect(of(row)).toBe(first);
    expect(made()).toBe(1);
    expect(of({ _id: "a", count: 1, ignored: 2 })).toBe(first);
    expect(of({ _id: "b", count: 1 })).not.toBe(first);
  });

  test("a row that says something else is a new object, and going back says the old thing again", () => {
    const { of } = shared();
    of({ _id: "a", count: 1 });
    expect(of({ _id: "a", count: 2 })).toEqual({ _id: "a", count: 2 });
    expect(of({ _id: "a", count: 1 })).toEqual({ _id: "a", count: 1 });
  });

  test("a read or a new message leaves what names a conversation as it was, a new name does not", () => {
    const naming = sharedBy((row: ChatSummary) => row.conversationId, namingOf);
    const before = [chat("a"), chat("b")].map(naming);
    expect(sameList(before, [chat("a"), chat("b", { unreadCount: 0, lastMessage: null })].map(naming))).toBe(before);
    expect(sameList(before, [chat("a"), chat("b", { displayName: "B" })].map(naming))).not.toBe(before);
  });
});

test("joining gives a row back as it was while it and what was added say the same", () => {
  const join = joining((row, talk: NonNullable<ChatSummary["talk"]>) => ({ ...row, talk }));
  const row = chat("a");
  expect(join(row, undefined)).toBe(row);
  const joined = join(row, { count: 1, why: "call back", bots: [] });
  expect(joined).toEqual({ ...row, talk: { count: 1, why: "call back", bots: [] } });
  expect(join(row, { count: 1, why: "call back", bots: [] })).toBe(joined);
  expect(join(row, { count: 2, why: "call back", bots: [] }).talk?.count).toBe(2);
  expect(join(chat("a", { unreadCount: 0 }), { count: 1, why: "call back", bots: [] }).unreadCount).toBe(0);
});
