import { describe, expect, test } from "bun:test";
import { IMESSAGE_PROFILE } from "../../shared/platform-profile";
import type { BridgeMessage } from "../../shared/types";
import { extractEventSuggestion, passesEchoGate, suggestionSchema, validateSuggestionSet } from "./suggestions";

function message(overrides: Partial<BridgeMessage> = {}): BridgeMessage {
  return {
    guid: "in-1", chatGuid: "chat-1", text: "we can hold september 19 but need an answer tomorrow. deposit is 50%",
    dateCreated: 1, dateRead: null, dateDelivered: null, isFromMe: false, service: "iMessage",
    sender: { address: "+1", name: "Jordan" }, attachments: [], special: null, sendEffect: null,
    reactions: [], replyToGuid: null, replyToPreview: null, replyToFromMe: null,
    isGroupEvent: false, error: 0, edited: false, retracted: false, ...overrides,
  };
}

function raw(text: string, overrides: Record<string, object | string | boolean | number | string[]> = {}): object {
  return { noReply: false, suggestions: [{
    kind: "text", strategy: "clarify", vibe: "curious", text, reaction: "none",
    targetMessageGuid: "", targetPartIndex: 0, basisMessageGuids: [],
    decisionOption: false, introducesCommitment: false, ...overrides,
  }] };
}

const options = (messages: BridgeMessage[]) => ({
  messages,
  renderedGuids: new Set(messages.map((item) => item.guid)),
  reactions: IMESSAGE_PROFILE.reactions,
});

describe("semantic suggestion validation", () => {
  test("rejects acknowledgment plus inbound restatement", () => {
    expect(passesEchoGate(
      "yeah sounds good, i'll confirm september 19 tomorrow and send the 50% deposit",
      message().text,
    )).toBe(false);
  });

  test("keeps a grounded question that advances the thread", () => {
    expect(passesEchoGate("is the deposit refundable?", message().text)).toBe(true);
  });

  test("normalizes optional text-only metadata from non-schema providers", () => {
    const result = validateSuggestionSet({ noReply: false, suggestions: [{
      strategy: "clarify", text: "what time works?",
      reaction: null, targetMessageGuid: null, targetPartIndex: null,
    }] }, options([message({ text: "when are you free?" })]));
    expect(result.ok).toBe(true);
  });

  test("rejects unsupported operational commitments", () => {
    const result = validateSuggestionSet(
      raw("i'll connect you with gucci", { introducesCommitment: true }),
      options([message()]),
    );
    expect(result.ok).toBe(false);
  });

  test("accepts explicit no-reply only for a closed exchange", () => {
    const closed = message({ text: "perfect thank you!!" });
    const result = validateSuggestionSet({ noReply: true, suggestions: [] }, options([closed]));
    expect(result).toEqual({ ok: true, value: { noReply: true, suggestions: [] } });
    expect(validateSuggestionSet({ noReply: true, suggestions: [{}] }, options([closed])).ok).toBe(false);
    expect(validateSuggestionSet({ noReply: true, suggestions: [] }, options([message({ text: "wya" })])).ok).toBe(false);
  });

  test("rejects copied facts disguised as a question", () => {
    expect(passesEchoGate("september 19?", message().text)).toBe(false);
  });

  test("rejects fabricated decisions, commitments, and people", () => {
    const unrelatedInbound = message({ text: "the event is next week" });
    expect(validateSuggestionSet(raw("yes, let us do it", {
      strategy: "answer", decisionOption: true,
    }), options([unrelatedInbound])).ok).toBe(false);

    const outbound = message({ guid: "out-1", isFromMe: true, text: "the venue is downtown", sender: null });
    expect(validateSuggestionSet(raw("i will send the venue", {
      strategy: "advance", basisMessageGuids: [outbound.guid], introducesCommitment: true,
    }), options([outbound, message({ text: "can you send it?" })])).ok).toBe(false);

    expect(validateSuggestionSet(raw("should i ask sarah?"), options([message({ text: "who should handle this?" })])).ok).toBe(false);
  });

  test("rejects an unrelated outbound citation for a fabricated commitment", () => {
    const outbound = message({ guid: "out-1", isFromMe: true, text: "sounds good", sender: null });
    const result = validateSuggestionSet(raw("yes, i will send 999 tomorrow", {
      strategy: "answer", basisMessageGuids: [outbound.guid], decisionOption: true, introducesCommitment: true,
    }), options([outbound, message()]));
    expect(result.ok).toBe(false);
  });

  test("rejects duplicate existing tapbacks", () => {
    const target = message({ reactions: [{ key: "like", isFromMe: true, senderName: null, senderAddress: null }] });
    const result = validateSuggestionSet({ noReply: false, suggestions: [{
      kind: "reaction", strategy: "react", vibe: "affirmative", text: "thumbs up",
      reaction: "like", targetMessageGuid: target.guid, targetPartIndex: 0,
      basisMessageGuids: [target.guid], decisionOption: false, introducesCommitment: false,
    }] }, options([target]));
    expect(result.ok).toBe(false);
  });

  test("takes reactions only from the set the thread's route can send", () => {
    const target = message({ text: "doors at 9 then" });
    const react = (reaction: string) => ({ noReply: false, suggestions: [{
      kind: "reaction", strategy: "react", vibe: "affirmative", text: "thumbs up",
      reaction, targetMessageGuid: target.guid, targetPartIndex: 0,
      basisMessageGuids: [target.guid], decisionOption: false, introducesCommitment: false,
    }] });
    expect(validateSuggestionSet(react("like"), { ...options([target]), reactions: ["like"] }).ok).toBe(true);
    expect(validateSuggestionSet(react("love"), { ...options([target]), reactions: ["like"] })).toEqual({
      ok: false, error: "all generated suggestions failed semantic validation (reaction-type:1)",
    });
    expect(validateSuggestionSet(react("like"), { ...options([target]), reactions: [] })).toEqual({
      ok: false, error: "all generated suggestions failed semantic validation (reaction-capability:1)",
    });
  });

  test("the schema's reaction enum is the route's set, after none", () => {
    const items = suggestionSchema(["love", "emoji:🔥"]).properties.suggestions.items;
    expect(items.properties.reaction.enum).toEqual(["none", "love", "emoji:🔥"]);
    expect(suggestionSchema([]).properties.suggestions.items.properties.reaction.enum).toEqual(["none"]);
  });
});

describe("extractEventSuggestion", () => {
  const now = new Date(2026, 7, 29, 12, 0);
  const agreed = [
    message({ guid: "in-2", text: "i work all week until 6:30 so like 8pm works any day this week" }),
    message({ guid: "out-2", isFromMe: true, text: "we can do sunday!", sender: null }),
    message({ guid: "in-3", text: "yeah sounds good to me!" }),
  ];
  const found = (overrides: Record<string, string | number | boolean> = {}): object => ({
    noReply: true,
    suggestions: [],
    event: {
      found: true, title: "Production call with Meghan", start: "2026-08-30T18:00",
      durationMinutes: 60, location: "", ...overrides,
    },
  });

  test("surfaces a grounded upcoming agreement", () => {
    const event = extractEventSuggestion(found(), agreed, now);
    expect(event).toEqual({
      title: "Production call with Meghan",
      start: "2026-08-30T18:00",
      durationMinutes: 60,
      location: null,
    });
  });

  test("found=false yields nothing", () => {
    expect(extractEventSuggestion(found({ found: false }), agreed, now)).toBeNull();
  });

  test("a missing event object yields nothing", () => {
    expect(extractEventSuggestion({ noReply: true, suggestions: [] }, agreed, now)).toBeNull();
  });

  test("drops an event when the thread never names a clock time", () => {
    const vague = [message({ text: "sunday works, see you then" })];
    expect(extractEventSuggestion(found(), vague, now)).toBeNull();
  });

  test("drops an event when the thread never names a day", () => {
    const vague = [message({ text: "8pm works whenever" })];
    expect(extractEventSuggestion(found(), vague, now)).toBeNull();
  });

  test("drops a start in the past, with a malformed shape, or with an impossible calendar date", () => {
    expect(extractEventSuggestion(found({ start: "2026-08-28T18:00" }), agreed, now)).toBeNull();
    expect(extractEventSuggestion(found({ start: "sunday 6pm" }), agreed, now)).toBeNull();
    expect(extractEventSuggestion(found({ start: "2027-02-31T18:00" }), agreed, now)).toBeNull();
  });

  test("coerces an out-of-range duration to an hour", () => {
    const event = extractEventSuggestion(found({ durationMinutes: 0 }), agreed, now);
    expect(event?.durationMinutes).toBe(60);
  });

  test("keeps a stated location", () => {
    const located = [
      ...agreed,
      message({ guid: "in-4", text: "come to the studio downtown" }),
    ];
    const event = extractEventSuggestion(found({ location: "the studio downtown" }), located, now);
    expect(event?.location).toBe("the studio downtown");
  });
});
