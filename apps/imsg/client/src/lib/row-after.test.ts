import { describe, expect, test } from "bun:test";
import type { ConversationView } from "../../../../../convex/comma/conversationView";
import { rowAfter } from "./row-after";

function makeRow(later?: ConversationView["later"]): ConversationView {
  return {
    _id: "conv-1" as ConversationView["_id"],
    platform: "imessage",
    kind: "dm",
    displayName: "Alex",
    participants: [{ address: "+15550001111", name: "Alex" }],
    lastMessage: { guid: "msg-1", text: "hi", dateCreated: 1000, isFromMe: false, senderName: "Alex" },
    flags: { unresponded: true },
    ...(later ? { later } : {}),
  } as unknown as ConversationView;
}

describe("rowAfter.settle", () => {
  test("clears snoozedUntil, returned, and due followUp while preserving non-due followUp", () => {
    const snoozed = makeRow({
      snoozedUntil: 9999,
      returned: { at: 100, reason: "time", until: 500 },
      followUp: { at: 500, since: 100, due: true },
    });
    const settled = rowAfter.settle(snoozed, "msg-1");
    expect(settled.later).toBeUndefined();
    expect(settled.flags).toBeUndefined();

    const withFutureFollowUp = makeRow({
      snoozedUntil: 9999,
      returned: { at: 100, reason: "time", until: 500 },
      followUp: { at: 9999, since: 100, due: false },
    });
    const settledFuture = rowAfter.settle(withFutureFollowUp, "msg-1");
    expect(settledFuture.later).toEqual({ followUp: { at: 9999, since: 100, due: false } });
  });
});
