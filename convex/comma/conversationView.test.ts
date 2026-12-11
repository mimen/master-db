import type { GenericId } from "convex/values";
import { describe, expect, test } from "vitest";

import { compactConversationView, compactFlags, expandFlags } from "./conversationView";

const id = (value: string) => value as GenericId<"comma_conversations">;

describe("conversationView", () => {
  test("omits defaults, falsy flags, and DM duplicates on a typical iMessage DM", () => {
    const compacted = compactConversationView({
      _id: id("c1"),
      platform: "imessage",
      primaryChatGuid: "iMessage;-;+16195550101",
      displayName: "Alex Rivera",
      kind: "dm",
      isGroup: false,
      participants: [{ address: "+16195550101", name: "Alex Rivera", photoUrl: null }],
      lastMessage: {
        guid: "m1",
        text: "On my way",
        dateCreated: 1000,
        isFromMe: false,
        senderName: "Alex Rivera",
        hasAttachments: false,
      },
      isSpam: false,
      hasGroupPhoto: false,
      groupPhotoUrl: null,
      unread: { count: 1, firstAt: 1000 },
      flags: { unresponded: false, waiting: false, unread: false, mutedUnresponded: false, pinned: false },
      unreadCount: 0,
      known: true,
      contactsAvailable: true,
      searchNames: ["alex rivera"],
    });

    expect(compacted).toEqual({
      _id: id("c1"),
      primaryChatGuid: "iMessage;-;+16195550101",
      displayName: "Alex Rivera",
      participants: [{ address: "+16195550101" }],
      lastMessage: { guid: "m1", text: "On my way", dateCreated: 1000 },
    });
  });

  test("preserves non-default flags, unknown markers, extra search terms, and group sender names", () => {
    const compacted = compactConversationView({
      _id: id("c2"),
      platform: "imessage",
      primaryChatGuid: "iMessage;+;chat1",
      displayName: "Launch Crew",
      kind: "group",
      isGroup: true,
      participants: [
        { address: "+16195550101", name: "Alex Rivera", photoUrl: "https://example.com/a.jpg" },
        { address: "+16195550199", name: null, photoUrl: null },
      ],
      lastMessage: {
        guid: "m2",
        text: "See you there",
        dateCreated: 2000,
        isFromMe: false,
        senderName: "Alex Rivera",
        hasAttachments: true,
      },
      isSpam: false,
      hasGroupPhoto: true,
      groupPhotoUrl: "https://example.com/g.jpg",
      unread: { count: 2, firstAt: 1900 },
      flags: { unresponded: true, waiting: false, unread: true, mutedUnresponded: false, pinned: true },
      unreadCount: 2,
      known: true,
      contactsAvailable: false,
      searchNames: ["alex rivera", "lex"],
    });

    expect(compacted).toEqual({
      _id: id("c2"),
      primaryChatGuid: "iMessage;+;chat1",
      displayName: "Launch Crew",
      kind: "group",
      isGroup: true,
      participants: [
        { address: "+16195550101", name: "Alex Rivera", photoUrl: "https://example.com/a.jpg" },
        { address: "+16195550199" },
      ],
      lastMessage: {
        guid: "m2",
        text: "See you there",
        dateCreated: 2000,
        senderName: "Alex Rivera",
        hasAttachments: true,
      },
      hasGroupPhoto: true,
      groupPhotoUrl: "https://example.com/g.jpg",
      unread: { count: 2, firstAt: 1900 },
      flags: { unresponded: true, unread: true, pinned: true },
      unreadCount: 2,
      contactsAvailable: false,
      searchNames: ["lex"],
    });
  });

  test("round-trips compactFlags and expandFlags", () => {
    const allFalse = { unresponded: false, waiting: false, unread: false, mutedUnresponded: false, pinned: false };
    expect(compactFlags(allFalse)).toBeUndefined();
    expect(expandFlags(undefined)).toEqual(allFalse);

    const mixed = { unresponded: true, waiting: false, unread: true, mutedUnresponded: false, pinned: false };
    expect(expandFlags(compactFlags(mixed))).toEqual(mixed);
  });
});
