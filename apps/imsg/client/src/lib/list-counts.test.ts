import { expect, test } from "bun:test";
import { computeCounts } from "@shared/chat-state";
import type { ChatSummary, ConversationId, TypeFilter } from "@shared/types";
import { listCounts } from "./list-counts";

const looked = new Set<number>();
const TYPES: TypeFilter[] = ["all", "known", "dm", "group", "unknown"];
/** Every mix of what a view asks about a row. */
const chat = (n: number, unread = (n & 8) !== 0): ChatSummary => ({
  conversationId: `c-${n}` as ConversationId, route: { platform: "imessage", accountId: null, imessage: { chatGuid: `iMessage;-;${n}` } }, displayName: `Person ${n}`, kind: n & 1 ? "group" : "dm", isGroup: (n & 1) === 1,
  known: (n & 2) === 0, isSpam: (n & 4) !== 0, participants: [], unreadCount: unread ? 1 : 0,
  lastMessage: { guid: `m-${n}`, text: "hi", dateCreated: 1, isFromMe: (n & 16) !== 0, senderName: null, hasAttachments: false },
  get flags() { looked.add(n); return { unread, unresponded: (n & 32) !== 0, waiting: (n & 64) !== 0, mutedUnresponded: (n & 128) !== 0, pinned: false }; },
  ...(n % 5 === 0 ? { draft: { source: "user" as const, text: "a draft", attachmentCount: 0, updatedAt: 1 } } : {}), ...(n % 7 === 0 ? { talk: { count: 1, why: "call back", bots: [] } } : {}),
});

test("the counts are those of the whole list, and only a row that changed is looked at again", () => {
  const chats = Array.from({ length: 256 }, (_, n) => chat(n));
  for (const type of TYPES) expect(listCounts(chats, type), type).toEqual(computeCounts(chats, type));
  looked.clear();
  const read = chats.map((row, n) => n === 40 ? chat(40, false) : row);
  const counts = TYPES.map((type) => listCounts(read, type));
  expect([...looked]).toEqual([40]);
  expect(counts).toEqual(TYPES.map((type) => computeCounts(read, type)));
  expect(counts[0]!.unread).toBe(127);
  expect(listCounts([], "all")).toEqual(computeCounts([], "all"));
});
