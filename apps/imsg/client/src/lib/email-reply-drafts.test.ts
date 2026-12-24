import { describe, expect, test } from "bun:test";
import type { ConversationId } from "@shared/types";

import { clearSavedEmailReply, getSavedEmailReply, setSavedEmailReply } from "./email-reply-drafts";

describe("email-reply-drafts", () => {
  const id = "conv-email-1" as ConversationId;
  const replyTo = {
    guid: "gmail:m1",
    isFromMe: false,
    from: { address: "a@example.com", name: "Alice" },
    to: [{ address: "me@example.com", name: "Me" }],
    cc: [],
    name: "Alice",
    date: 1_700_000_000_000,
    text: "Hello",
  };

  test("stores, restores, and clears unsent reply state per thread", () => {
    clearSavedEmailReply(id);
    expect(getSavedEmailReply(id)).toBeNull();

    setSavedEmailReply(id, {
      mode: "replyAll",
      replyTo,
      to: [{ address: "a@example.com", name: "Alice" }],
      cc: [{ address: "b@example.com", name: "Bob" }],
      typed: { to: "", cc: "c@ex" },
      subjectText: "Re: Hello",
      text: "Draft paragraph",
      files: [],
    });

    const restored = getSavedEmailReply(id);
    expect(restored?.mode).toBe("replyAll");
    expect(restored?.text).toBe("Draft paragraph");
    expect(restored?.typed.cc).toBe("c@ex");

    clearSavedEmailReply(id);
    expect(getSavedEmailReply(id)).toBeNull();
  });
});
