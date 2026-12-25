import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { ALLOWED_EMAIL } from "../_lib/authed";
import schema from "../schema";
import { aiPayload, coreMessagingPayload, gmailPayload, imessagePayload, legacyTriagePayload, outboxPayload, type CommaOutboxPayload } from "../schema/comma/validators";
import { normalizeModules } from "../test-utils.vitest";

import { laneOf } from "./lanes";
import { AUTO_RETRY } from "./outbox";
import { reactionsOf } from "./reactionStore";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);
const SECRET = "bridge-secret";
const previous = process.env.COMMA_BRIDGE_SECRET;
beforeEach(() => {
  process.env.COMMA_BRIDGE_SECRET = SECRET;
});
afterEach(() => {
  if (previous === undefined) delete process.env.COMMA_BRIDGE_SECRET;
  else process.env.COMMA_BRIDGE_SECRET = previous;
});

type T = TestConvex<typeof schema>;

async function setup(): Promise<{ t: T; as: ReturnType<T["withIdentity"]>; c: Id<"comma_conversations"> }> {
  const t = convexTest(schema, modules);
  const userId = await t.run((ctx) => ctx.db.insert("users", { email: ALLOWED_EMAIL }));
  const c = await t.run((ctx) =>
    ctx.db.insert("comma_conversations", {
      conversationKey: "dm:+15550001111",
      primaryChatGuid: "iMessage;-;+15550001111",
      chatGuids: ["iMessage;-;+15550001111"],
      displayName: "Alex",
      isGroup: false,
      participants: [],
      lastMessageAt: 1,
      isSpam: false,
      hasGroupPhoto: false,
      updatedAt: 1,
    }),
  );
  return { t, as: t.withIdentity({ subject: `${userId}|session` }), c };
}

const send = { kind: "send" as const, text: "hello" };

describe("enqueue", () => {
  test("is idempotent on clientKey and inserts one temp bubble", async () => {
    const { t, as, c } = await setup();
    const a = await as.mutation(api.comma.outbox.enqueue, { clientKey: "k1", conversationId: c, payload: send });
    const b = await as.mutation(api.comma.outbox.enqueue, { clientKey: "k1", conversationId: c, payload: send });
    const temps = await t.run((ctx) => ctx.db.query("comma_messages").collect());
    expect(a).toBe(b);
    expect(temps.map((m) => [m.guid, m.text, m.clientKey])).toEqual([["temp-k1", "hello", "k1"]]);
  });

  test.each([
    ["iMessage;-;+15550001111", "iMessage"],
    ["SMS;-;+15550001111", "SMS"],
    ["RCS;-;+15550001111", "SMS"],
  ])("a send out on %s gets a %s temp bubble", async (primaryChatGuid, service) => {
    const { t, as, c } = await setup();
    await t.run((ctx) => ctx.db.patch(c, { primaryChatGuid, chatGuids: [primaryChatGuid] }));
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "k1", conversationId: c, payload: send });
    const [temp] = await t.run((ctx) => ctx.db.query("comma_messages").collect());
    expect(temp?.imessage?.service).toBe(service);
  });

  test("requires Convex Auth", async () => {
    const { t, c } = await setup();
    await expect(t.mutation(api.comma.outbox.enqueue, { clientKey: "k", conversationId: c, payload: send })).rejects.toThrow();
  });
});

describe("the route's profile", () => {
  const onSms = async (isGroup = false) => {
    const env = await setup();
    await env.t.run((ctx) => ctx.db.patch(env.c, { primaryChatGuid: "SMS;-;+15550001111", chatGuids: ["SMS;-;+15550001111"], isGroup }));
    return env;
  };
  const enqueue = (as: Awaited<ReturnType<typeof setup>>["as"], c: Id<"comma_conversations">, payload: CommaOutboxPayload, clientKey = "k") =>
    as.mutation(api.comma.outbox.enqueue, { clientKey, conversationId: c, payload });

  test.each<[CommaOutboxPayload, string]>([
    [{ kind: "react", messageGuid: "m1", reaction: "love", remove: false }, "SMS can't send reactions"],
    [{ kind: "edit", messageGuid: "m1", text: "fixed" }, "SMS can't edit messages"],
    [{ kind: "unsend", messageGuid: "m1" }, "SMS can't unsend messages"],
    [{ kind: "typing", active: true, expiresAt: 1 }, "SMS can't show typing"],
    [{ kind: "send", text: "hi", replyToGuid: "m1" }, "SMS can't reply to a message"],
  ])("an SMS route rejects %o with its reason and queues nothing", async (payload, reason) => {
    const { t, as, c } = await onSms();
    await expect(enqueue(as, c, payload)).rejects.toThrow(reason);
    expect(await t.run((ctx) => ctx.db.query("comma_outbox").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("comma_messages").collect())).toEqual([]);
  });

  test("an SMS group can't be renamed or managed", async () => {
    const { as, c } = await onSms(true);
    await expect(enqueue(as, c, { kind: "rename", name: "Crew" })).rejects.toThrow("SMS can't name a group");
    await expect(enqueue(as, c, { kind: "participant", address: "+15550002222", action: "add" })).rejects.toThrow("SMS can't add or remove people");
    await expect(enqueue(as, c, { kind: "leaveGroup" })).rejects.toThrow("SMS can't leave a group");
  });

  test("an SMS route still sends text, attachments, schedules and deletes", async () => {
    const { as, c } = await onSms();
    await enqueue(as, c, send, "k1");
    await enqueue(as, c, { kind: "schedule", text: "later", sendAt: 2 }, "k2");
    await enqueue(as, c, { kind: "delete", messageGuid: "m1" }, "k3");
    await enqueue(as, c, { kind: "sendContact", name: "Sam", address: "+15550002222" }, "k4");
  });

  test("iMessage takes every one of them, but only the six tapbacks", async () => {
    const { as, c } = await setup();
    await enqueue(as, c, { kind: "react", messageGuid: "m1", reaction: "love", remove: false }, "k1");
    await enqueue(as, c, { kind: "edit", messageGuid: "m1", text: "fixed" }, "k2");
    await enqueue(as, c, { kind: "typing", active: true, expiresAt: 1 }, "k3");
    await enqueue(as, c, { kind: "send", text: "hi", replyToGuid: "m1" }, "k4");
    await expect(enqueue(as, c, { kind: "react", messageGuid: "m1", reaction: "emoji", remove: false }, "k5")).rejects.toThrow("iMessage can't send that reaction");
  });

  test("a group command in a one-to-one conversation is rejected", async () => {
    const { as, c } = await setup();
    await expect(enqueue(as, c, { kind: "leaveGroup" })).rejects.toThrow("That only works in a group conversation");
  });

  test("model work and triage never consult the route", async () => {
    const { as, c } = await onSms();
    await enqueue(as, c, { kind: "identify" }, "k1");
    await enqueue(as, c, { kind: "markRead" }, "k2");
    await enqueue(as, c, { kind: "pin", value: true }, "k3");
  });
});

describe("the echo", () => {
  test("replaces the temp row that carries the same clientKey", async () => {
    const { t, as, c } = await setup();
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "k1", conversationId: c, payload: send });
    await t.mutation(internal.comma.internal.upsertMessages, {
      messages: [
        {
          guid: "real-1",
          conversationId: c,
          chatGuid: "iMessage;-;+15550001111",
          dateCreated: 5,
          isFromMe: true,
          text: "hello",
          service: "iMessage",
          error: 0,
          edited: false,
          retracted: false,
          isTapback: false,
          reactions: [],
          isGroupEvent: false,
          mentions: [],
          attachmentGuids: [],
          clientKey: "k1",
          sourceVersion: 1000,
        },
      ],
    });
    const guids = await t.run(async (ctx) => (await ctx.db.query("comma_messages").collect()).map((m) => m.guid));
    expect(guids).toEqual(["real-1"]);
  });
});

describe("claim and complete", () => {
  test("an expired lease makes a send unknown but returns an idempotent kind to pending", async () => {
    const { t, as, c } = await setup();
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "s", conversationId: c, payload: send });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "p", conversationId: c, payload: { kind: "markRead" } });
    const claimed = await t.mutation(internal.comma.outbox.claimOutbox, { now: 1000, leaseMs: 100, limit: 10, lane: "imessage" });
    expect(claimed.map((r) => r.clientKey).sort()).toEqual(["p", "s"]);
    await t.mutation(internal.comma.outbox.claimOutbox, { now: 5000, leaseMs: 100, limit: 0, lane: "imessage" });
    const rows = await t.run((ctx) => ctx.db.query("comma_outbox").collect());
    const status = Object.fromEntries(rows.map((r) => [r.clientKey, r.status]));
    expect(status).toEqual({ s: "unknown", p: "pending" });
  });

  const real = (c: Id<"comma_conversations">, guid: string, clientKey?: string) => ({
    guid, conversationId: c, chatGuid: "iMessage;-;+15550001111", dateCreated: 5, isFromMe: true, text: "hello",
    service: "iMessage" as const, error: 0, edited: false, retracted: false, isTapback: false, reactions: [], isGroupEvent: false,
    mentions: [], attachmentGuids: [], sourceVersion: 1000, ...(clientKey ? { clientKey } : {}),
  });
  const rows = (t: T) => t.run(async (ctx) => ({
    guids: (await ctx.db.query("comma_messages").collect()).map((m) => m.guid),
    last: (await ctx.db.query("comma_conversations").first())?.lastMessage?.guid,
  }));

  test("a send moves the conversation preview before the bridge sees it", async () => {
    const { t, as, c } = await setup();
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "s", conversationId: c, payload: send });
    const conversation = await t.run((ctx) => ctx.db.get(c));
    expect(conversation?.lastMessage).toMatchObject({ guid: "temp-s", text: "hello", isFromMe: true });
    expect(conversation?.lastMessageAt).toBeGreaterThan(1);
  });

  test("a confirmed send keeps its temp until the real row lands, whichever arrives first", async () => {
    for (const echoFirst of [false, true]) {
      const { t, as, c } = await setup();
      await as.mutation(api.comma.outbox.enqueue, { clientKey: "s", conversationId: c, payload: send });
      const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: 1, leaseMs: 1000, limit: 10, lane: "imessage" });
      const complete = () => t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "s", claimToken: claim.claimToken!, status: "sent", resultGuid: "REAL-GUID" });
      const echo = () => t.mutation(internal.comma.internal.upsertMessages, { messages: [real(c, "REAL-GUID")] });
      await (echoFirst ? echo() : complete());
      expect((await rows(t)).guids).toContain(echoFirst ? "REAL-GUID" : "temp-s");
      await (echoFirst ? complete() : echo());
      expect(await rows(t)).toEqual({ guids: ["REAL-GUID"], last: "REAL-GUID" });
    }
  });

  test("complete records the outcome", async () => {
    const { t, as, c } = await setup();
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "s", conversationId: c, payload: send });
    const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: 1, leaseMs: 1000, limit: 10, lane: "imessage" });
    await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "s", claimToken: claim.claimToken!, status: "failed", error: "BB 500" });
    const states = await as.query(api.comma.outbox.outboxStatusFor, { clientKeys: ["s"] });
    expect(states).toEqual([{ clientKey: "s", status: "failed", error: "BB 500" }]);
  });

  test("an email reply that did not go out says who it was to and what it carried, and one still going says neither", async () => {
    const { t, as, c } = await setup();
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["%PDF"], { type: "application/pdf" })));
    const email = { to: ["Sam <sam@venue.test>"], cc: ["pat@agency.test"], subject: "Doors", attachments: [{ storageId, filename: "plan.pdf", mimeType: "application/pdf" }] };
    const row = { conversationId: c, lane: "gmail" as const, payload: { kind: "send" as const, text: "8 works", email }, attempts: 1, createdAt: 1, updatedAt: 1 };
    await t.run(async (ctx) => {
      await ctx.db.insert("comma_outbox", { ...row, clientKey: "lost", status: "failed" });
      await ctx.db.insert("comma_outbox", { ...row, clientKey: "going", status: "claimed" });
    });
    expect(await as.query(api.comma.outbox.outboxStatusFor, { clientKeys: ["lost", "going"] })).toEqual([
      { clientKey: "lost", status: "failed", email: { to: email.to, cc: email.cc, subject: "Doors", files: [{ storageId, filename: "plan.pdf", mimeType: "application/pdf", size: 4 }] } },
      { clientKey: "going", status: "claimed" },
    ]);
  });

  for (const ending of ["failed", "unknown", "lease lost"] as const) {
    test(`a send that ends ${ending} leaves the queue: its bubble shows Not delivered at that moment`, async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const { t, as, c } = await setup();
        vi.setSystemTime(1_000);
        await as.mutation(api.comma.outbox.enqueue, { clientKey: "s", conversationId: c, payload: send });
        const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: 1_000, leaseMs: 1000, limit: 10, lane: "imessage" });
        vi.setSystemTime(9_000);
        if (ending === "lease lost") await t.mutation(internal.comma.outbox.claimOutbox, { now: 9_000, leaseMs: 1000, limit: 10, lane: "imessage" });
        else await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "s", claimToken: claim.claimToken!, status: ending, error: "BB 500" });
        const temp = await t.run((ctx) => ctx.db.query("comma_messages").withIndex("by_guid", (q) => q.eq("guid", "temp-s")).unique());
        expect(temp).toMatchObject({ imessage: { error: 1 }, dateCreated: 9_000 });
      } finally {
        vi.useRealTimers();
      }
    });
  }

  // The bridge sends one command at a time, and each send lands with the time the Mac sent it.
  const bridgeSends = async (t: T, c: Id<"comma_conversations">, key: string, status: "sent" | "failed", at: number) => {
    const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: Date.now(), leaseMs: 60_000, limit: 1, lane: "imessage" });
    expect(claim?.clientKey).toBe(key);
    if (status === "sent") await t.mutation(internal.comma.internal.upsertMessages, { messages: [{ ...real(c, `REAL-${key}`), text: key, dateCreated: at }] });
    await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: key, claimToken: claim!.claimToken!, status, ...(status === "sent" ? { resultGuid: `REAL-${key}` } : { error: "BB 500" }) });
  };
  const inbound = (t: T, c: Id<"comma_conversations">, guid: string, at: number) =>
    t.mutation(internal.comma.internal.upsertMessages, { messages: [{ ...real(c, guid), isFromMe: false, text: guid, dateCreated: at }] });
  const enqueueBurst = async (as: ReturnType<T["withIdentity"]>, c: Id<"comma_conversations">, keys: string[]) => {
    for (const key of keys) await as.mutation(api.comma.outbox.enqueue, { clientKey: key, conversationId: c, payload: { kind: "send", text: key } });
  };

  test("a burst keeps its newest queued send as the preview while the sends before it land", async () => {
    const { t, as, c } = await setup();
    await enqueueBurst(as, c, ["a", "b", "c"]);
    const later = Date.now() + 60_000;
    const previews: unknown[] = [];
    await inbound(t, c, "IN", later);
    previews.push((await rows(t)).last);
    for (const [i, key] of ["a", "b", "c"].entries()) {
      await bridgeSends(t, c, key, "sent", later + 1 + i);
      previews.push((await rows(t)).last);
    }
    expect(previews).toEqual(["temp-c", "temp-c", "temp-c", "REAL-c"]);
  });

  test("a failed send in a burst never holds the preview once nothing is queued", async () => {
    const { t, as, c } = await setup();
    await enqueueBurst(as, c, ["a", "b"]);
    const later = Date.now() + 60_000;
    const previews: unknown[] = [];
    await bridgeSends(t, c, "a", "failed", later);
    previews.push((await rows(t)).last);
    await bridgeSends(t, c, "b", "sent", later + 1);
    previews.push((await rows(t)).last);
    await inbound(t, c, "IN", later + 2);
    previews.push((await rows(t)).last);
    expect(previews).toEqual(["temp-b", "REAL-b", "IN"]);
  });
});

describe("lanes", () => {
  const suggestions = { kind: "suggestions" as const, model: "opus" as const, refresh: false };
  const claim = (t: T, now: number, lane: "imessage" | "ai", limit = 10) =>
    t.mutation(internal.comma.outbox.claimOutbox, { now, leaseMs: 100, limit, lane });

  test("the kind groups partition every payload kind, and only model work leaves the iMessage lane", () => {
    const kinds = (union: { members: { fields: { kind: { value: string } } }[] }) => union.members.map((m) => m.fields.kind.value);
    const groups = [coreMessagingPayload, imessagePayload, gmailPayload, aiPayload, legacyTriagePayload].flatMap(kinds);
    expect(groups.sort()).toEqual(kinds(outboxPayload).sort());
    expect(new Set(groups).size).toBe(groups.length);
    expect(kinds(outboxPayload).filter((kind) => laneOf("imessage", { kind } as CommaOutboxPayload).lane === "ai").sort())
      .toEqual(["clearSuggestionLearning", "identify", "suggestionFeedback", "suggestions", "transcribe"]);
  });

  test("enqueue stamps each row with its lane", async () => {
    const { t, as, c } = await setup();
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "s", conversationId: c, payload: send });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "f", conversationId: c, payload: { kind: "createFaceTimeLink" } });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "a", conversationId: c, payload: suggestions });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "x", conversationId: c, payload: { kind: "transcribe", attachmentGuid: "att" } });
    const rows = await t.run((ctx) => ctx.db.query("comma_outbox").collect());
    expect(Object.fromEntries(rows.map((r) => [r.clientKey, r.lane]))).toEqual({ s: "imessage", f: "imessage", a: "ai", x: "ai" });
  });

  test("a lane claims only its own rows, so a claimed AI command never holds back a send", async () => {
    const { t, as, c } = await setup();
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "s", conversationId: c, payload: send });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "a", conversationId: c, payload: suggestions });
    expect((await t.query(api.comma.outbox.pendingOutbox, { bridgeKey: SECRET, lane: "ai" })).map((r) => r.clientKey)).toEqual(["a"]);
    expect((await claim(t, 1000, "ai", 1)).map((r) => r.clientKey)).toEqual(["a"]);
    expect((await claim(t, 1001, "imessage", 1)).map((r) => r.clientKey)).toEqual(["s"]);
    expect(await claim(t, 1002, "ai")).toEqual([]);
  });

  test("a lane expires only its own leases", async () => {
    const { t, as, c } = await setup();
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "a", conversationId: c, payload: suggestions });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "s", conversationId: c, payload: send });
    await claim(t, 1000, "ai");
    await claim(t, 1000, "imessage");
    await claim(t, 5000, "imessage", 0);
    const status = async () => Object.fromEntries((await t.run((ctx) => ctx.db.query("comma_outbox").collect())).map((r) => [r.clientKey, r.status]));
    expect(await status()).toEqual({ a: "claimed", s: "unknown" });
    await claim(t, 5000, "ai", 0);
    expect(await status()).toEqual({ a: "pending", s: "unknown" });
  });
});

describe("pendingOutbox", () => {
  test("only answers the bridge secret", async () => {
    const { t, as, c } = await setup();
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "s", conversationId: c, payload: send });
    await expect(t.query(api.comma.outbox.pendingOutbox, { bridgeKey: "wrong", lane: "imessage" })).rejects.toThrow();
    const rows = await t.query(api.comma.outbox.pendingOutbox, { bridgeKey: SECRET, lane: "imessage" });
    expect(rows.map((r) => r.clientKey)).toEqual(["s"]);
  });
});

describe("routes", () => {
  test("enqueue stamps the conversation's primary chat, and a claim carries it to the bridge", async () => {
    const { t, as, c } = await setup();
    await t.run((ctx) => ctx.db.patch(c, { primaryChatGuid: "SMS;-;+15550001111", chatGuids: ["SMS;-;+15550001111", "iMessage;-;+15550001111"] }));
    const id = await as.mutation(api.comma.outbox.enqueue, { clientKey: "k1", conversationId: c, payload: send });
    // The primary moving after enqueue does not move a command already queued.
    await t.run((ctx) => ctx.db.patch(c, { primaryChatGuid: "iMessage;-;+15550001111" }));
    expect((await t.run((ctx) => ctx.db.get(id)))?.route).toEqual({ platform: "imessage", chatGuid: "SMS;-;+15550001111" });
    const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: 1, leaseMs: 1000, limit: 1, lane: "imessage" });
    expect(claim?.route).toEqual({ platform: "imessage", chatGuid: "SMS;-;+15550001111" });
    const temp = await t.run((ctx) => ctx.db.query("comma_messages").collect());
    expect(temp.map((m) => [m.imessage?.chatGuid, m.imessage?.service])).toEqual([["SMS;-;+15550001111", "SMS"]]);
  });

});

test("global/new-chat commands enqueue without a conversation; other kinds require an existing one", async () => {
  const { t, as, c } = await setup();
  for (const payload of [{ kind: "createChat" as const, addresses: ["one"], text: "hi" }, { kind: "clearSuggestionLearning" as const }]) {
    const id = await as.mutation(api.comma.outbox.enqueue, { clientKey: payload.kind, payload });
    expect((await t.run((ctx) => ctx.db.get(id)))?.conversationId).toBeUndefined();
    expect(await as.mutation(api.comma.outbox.enqueue, { clientKey: payload.kind, payload })).toBe(id);
  }
  await expect(as.mutation(api.comma.outbox.enqueue, { clientKey: "bad", payload: send })).rejects.toThrow("conversationId is required");
  await t.run((ctx) => ctx.db.delete(c));
  await expect(as.mutation(api.comma.outbox.enqueue, { clientKey: "missing", conversationId: c, payload: send })).rejects.toThrow("Conversation not found");
});

describe("createChat service", () => {
  const createChatMessage = (chatGuid: string, service: "iMessage" | "SMS") => ({
    guid: `msg-${service}`,
    chatGuid,
    text: "hello",
    dateCreated: 1000,
    dateRead: null,
    dateDelivered: null,
    isFromMe: true,
    service,
    sender: null,
    attachments: [],
    special: null,
    sendEffect: null,
    reactions: [],
    replyToGuid: null,
    replyToPreview: null,
    replyToFromMe: null,
    isGroupEvent: false,
    error: 0,
    edited: false,
    retracted: false,
  });

  test("enqueue accepts createChat with SMS, iMessage, and omitted service", async () => {
    const { t, as } = await setup();
    const cases = [
      { key: "create-sms", payload: { kind: "createChat" as const, addresses: ["+15550002222"], text: "hi", service: "SMS" as const }, expected: "SMS" },
      { key: "create-imessage", payload: { kind: "createChat" as const, addresses: ["+15550002222"], text: "hi", service: "iMessage" as const }, expected: "iMessage" },
      { key: "create-default", payload: { kind: "createChat" as const, addresses: ["+15550002222"], text: "hi" }, expected: undefined },
    ];
    for (const { key, payload, expected } of cases) {
      const id = await as.mutation(api.comma.outbox.enqueue, { clientKey: key, payload });
      const row = await t.run((ctx) => ctx.db.get(id));
      expect(row?.lane).toBe("imessage");
      expect(row?.conversationId).toBeUndefined();
      expect(row?.payload).toEqual(payload);
      expect(row?.payload.kind === "createChat" ? row.payload.service : "wrong").toBe(expected);
    }
    await expect(
      as.mutation(api.comma.outbox.enqueue, {
        clientKey: "create-invalid",
        payload: { kind: "createChat", addresses: ["+15550002222"], text: "hi", service: "RCS" } as never,
      }),
    ).rejects.toThrow();
  });

  test.each(["SMS", "iMessage"] as const)("completeOutbox accepts a createChat result with service %s", async (service) => {
    const { t, as } = await setup();
    const clientKey = `create-result-${service}`;
    const commandId = await as.mutation(api.comma.outbox.enqueue, {
      clientKey,
      payload: { kind: "createChat", addresses: ["+15550002222"], text: "hello", service },
    });
    const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: 1000, leaseMs: 1000, limit: 1, lane: "imessage" });
    const chatGuid = `${service};-;+15550002222`;
    const result = {
      kind: "createChat" as const,
      chatGuid,
      service,
      isGroup: false,
      participants: ["+15550002222"],
      message: createChatMessage(chatGuid, service),
    };
    expect(
      await t.mutation(internal.comma.outbox.completeOutbox, {
        clientKey,
        claimToken: claim!.claimToken!,
        status: "sent",
        resultGuid: result.message.guid,
        result,
      }),
    ).toBe(true);
    expect(await as.query(api.comma.outbox.getCommand, { commandId })).toMatchObject({
      commandId,
      clientKey,
      status: "sent",
      result: { kind: "createChat", chatGuid, service },
    });
  });

  test("completeOutbox rejects a createChat result with an invalid service", async () => {
    const { t, as } = await setup();
    const clientKey = "create-result-invalid";
    await as.mutation(api.comma.outbox.enqueue, {
      clientKey,
      payload: { kind: "createChat", addresses: ["+15550002222"], text: "hello" },
    });
    const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: 1000, leaseMs: 1000, limit: 1, lane: "imessage" });
    await expect(
      t.mutation(internal.comma.outbox.completeOutbox, {
        clientKey,
        claimToken: claim!.claimToken!,
        status: "sent",
        result: {
          kind: "createChat",
          chatGuid: "RCS;-;+15550002222",
          service: "RCS",
          isGroup: false,
          participants: ["+15550002222"],
          message: createChatMessage("RCS;-;+15550002222", "SMS"),
        } as never,
      }),
    ).rejects.toThrow();
  });
});

test("getCommand authenticates and returns only the receipt, including validated typed results", async () => {
  const { t, as, c } = await setup();
  const commandId = await as.mutation(api.comma.outbox.enqueue, { clientKey: "typed", conversationId: c, payload: { kind: "markRead" } });
  await expect(t.query(api.comma.outbox.getCommand, { commandId })).rejects.toThrow();
  const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: 1000, leaseMs: 100, limit: 1, lane: "imessage" });
  const args = { clientKey: "typed", claimToken: claim.claimToken!, status: "sent" as const };
  await expect(t.mutation(internal.comma.outbox.completeOutbox, { ...args, result: { kind: "mute", ok: true } })).rejects.toThrow("Result kind");
  await expect(t.mutation(internal.comma.outbox.completeOutbox, { ...args, result: { kind: "markRead", ok: false } as never })).rejects.toThrow();
  await t.mutation(internal.comma.outbox.completeOutbox, { ...args, result: { kind: "markRead", ok: true } });
  expect(await as.query(api.comma.outbox.getCommand, { commandId })).toEqual({ commandId, clientKey: "typed", status: "sent", result: { kind: "markRead", ok: true }, updatedAt: expect.any(Number) });
  await t.run((ctx) => ctx.db.delete(commandId));
  expect(await as.query(api.comma.outbox.getCommand, { commandId })).toBeNull();
});

test("renewal is fenced, cannot resurrect an expired lease, and prevents expiry while live", async () => {
  const { t, as, c } = await setup();
  const commandId = await as.mutation(api.comma.outbox.enqueue, { clientKey: "lease", conversationId: c, payload: { kind: "identify" } });
  const [first] = await t.mutation(internal.comma.outbox.claimOutbox, { now: 1000, leaseMs: 100, limit: 1, lane: "ai" });
  const renew = { clientKey: "lease", now: 1050, leaseMs: 100, claimToken: first.claimToken! };
  expect(await t.mutation(internal.comma.outbox.renewOutbox, { ...renew, claimToken: "stale" })).toBe(false);
  expect(await t.mutation(internal.comma.outbox.renewOutbox, renew)).toBe(true);
  expect(await t.mutation(internal.comma.outbox.claimOutbox, { now: 1120, leaseMs: 100, limit: 1, lane: "ai" })).toEqual([]);
  expect(await t.mutation(internal.comma.outbox.renewOutbox, { ...renew, now: 1150 })).toBe(false);
  const [second] = await t.mutation(internal.comma.outbox.claimOutbox, { now: 1200, leaseMs: 100, limit: 1, lane: "ai" });
  expect(second.claimToken).not.toBe(first.claimToken);
  const before = await t.run((ctx) => ctx.db.get(commandId));
  expect(await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "lease", claimToken: first.claimToken!, status: "failed", error: "late" })).toBe(false);
  expect(await t.mutation(internal.comma.outbox.renewOutbox, { ...renew, now: 1250 })).toBe(false);
  expect(await t.run((ctx) => ctx.db.get(commandId))).toEqual(before);
  expect(await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "lease", claimToken: second.claimToken!, status: "sent", result: { kind: "identify", contact: { name: null, confidence: "low", reasoning: "test" } } })).toBe(true);
  const terminal = await t.run((ctx) => ctx.db.get(commandId));
  // Duplicate receipts are acknowledged without rewriting terminal data.
  expect(await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "lease", claimToken: second.claimToken!, status: "sent" })).toBe(true);
  expect(await t.run((ctx) => ctx.db.get(commandId))).toEqual(terminal);
});

test("every new kind has the specified expiry policy and legacy claims remain valid", async () => {
  const { t, c } = await setup();
  const retryable = ["pin", "mute", "markRead", "markUnread", "settle", "unsettle", "rename", "typing", "clearSuggestionLearning", "suggestions", "identify", "transcribe", "archive", "unarchive", "personSummary"];
  expect(Object.keys(AUTO_RETRY).filter((kind) => AUTO_RETRY[kind as keyof typeof AUTO_RETRY]).sort()).toEqual(retryable.sort());
  const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["attachment"])));
  const payloads: CommaOutboxPayload[] = [
    { kind: "sendAttachment", storageId, filename: "a.txt", mimeType: "text/plain", isAudioMessage: false },
    { kind: "suggestionFeedback", feedback: { suggestion: { id: "s", kind: "text", strategy: "answer", vibe: "affirmative", text: "yes", reaction: null, targetMessageGuid: null, targetMessagePreview: null, targetPartIndex: null }, selectedModel: "opus", servedModel: "opus", recipeVersion: 1, selectedAt: 1, finalText: "yes" } },
    { kind: "createChat", addresses: [], text: "hi" }, { kind: "sendContact", name: "a", address: "a" },
    { kind: "participant", address: "a", action: "add" }, { kind: "leaveGroup" }, { kind: "deleteChat", chatGuid: "a" },
    { kind: "sendScheduledNow", bbId: 1 }, { kind: "createFaceTimeLink" }, { kind: "typing", active: true, expiresAt: 3 },
    { kind: "clearSuggestionLearning" }, { kind: "suggestions", model: "terra", refresh: true }, { kind: "identify" },
    { kind: "transcribe", attachmentGuid: "a" },
  ];
  for (const payload of payloads) {
    // A legacy claimed row can have no claim token until the next claim.
    await t.run((ctx) => ctx.db.insert("comma_outbox", { clientKey: payload.kind, conversationId: c,
      payload, lane: laneOf("imessage", payload).lane,
      status: "claimed", attempts: 1, leaseUntil: 10, createdAt: 1, updatedAt: 1 }));
  }
  for (const lane of ["imessage", "ai"] as const) await t.mutation(internal.comma.outbox.claimOutbox, { now: 20, leaseMs: 100, limit: 0, lane });
  for (const row of await t.run((ctx) => ctx.db.query("comma_outbox").collect())) {
    expect(row.status).toBe(AUTO_RETRY[row.payload.kind] ? "pending" : "unknown");
    expect(row.claimToken).toBeUndefined();
  }
});

test("an expired side-effect claim cannot overwrite unknown with a late receipt", async () => {
  const { t, as, c } = await setup();
  const commandId = await as.mutation(api.comma.outbox.enqueue, { clientKey: "late-send", conversationId: c, payload: send });
  const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: 100, leaseMs: 100, limit: 1, lane: "imessage" });
  await t.mutation(internal.comma.outbox.claimOutbox, { now: 300, leaseMs: 100, limit: 0, lane: "imessage" });
  expect(await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "late-send", claimToken: claim.claimToken!, status: "sent" })).toBe(false);
  expect((await as.query(api.comma.outbox.getCommand, { commandId }))?.status).toBe("unknown");
  const outsiderId = await t.run((ctx) => ctx.db.insert("users", { email: "outsider@example.com" }));
  await expect(t.withIdentity({ subject: `${outsiderId}|session` }).query(api.comma.outbox.getCommand, { commandId })).rejects.toThrow();
});

test("claimOutbox skips expired rows ahead of a fresh command even when limit is 1", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const { NOT_SENT_AFTER_MS } = await import("../../apps/imsg/shared/pending-send");
  const { t, as, c } = await setup();
  await as.mutation(api.comma.outbox.enqueue, { clientKey: "stale-send", conversationId: c, payload: send });
  const later = 1000 + NOT_SENT_AFTER_MS + 1000;
  vi.setSystemTime(later);
  await as.mutation(api.comma.outbox.enqueue, { clientKey: "fresh-send", conversationId: c, payload: send });
  const claimed = await t.mutation(internal.comma.outbox.claimOutbox, { now: later, leaseMs: 1000, limit: 1, lane: "imessage" });
  expect(claimed.map((row) => row.clientKey)).toEqual(["fresh-send"]);
  const stale = await t.run((ctx) => ctx.db.query("comma_outbox").withIndex("by_clientKey", (q) => q.eq("clientKey", "stale-send")).unique());
  expect(stale?.status).toBe("failed");
});

test("the full cutover schema keeps legacy rows valid and registers new state tables and indexes", async () => {
  const { t, as, c } = await setup();
  const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["photo"])));
  await t.run(async (ctx) => {
    await ctx.db.patch(c, { rawDisplayName: "raw", groupPhotoGuid: "photo", groupPhotoStorageId: storageId });
    await ctx.db.insert("comma_attachments", { guid: "voice", messageGuid: "m", conversationId: c,
      isSticker: false, hideAttachment: false, isOnDisk: true, sourceVersion: 1,
      transcriptState: "failed", transcriptError: "unavailable", transcriptDetail: "local model missing" });
    const shelf = { conversationId: c, anchorGuid: "m", createdAt: 1, payload: { suggestions: [], event: null,
      recipeVersion: 1, selectedModel: "opus" as const, servedModel: "opus" as const, fallback: false, noReply: true } };
    await ctx.db.insert("comma_suggestions", shelf);
    await ctx.db.insert("comma_suggestions", { ...shelf, model: "terra" });
    expect(await ctx.db.query("comma_suggestions").withIndex("by_conversation_model", (q) => q.eq("conversationId", c).eq("model", "terra")).collect()).toHaveLength(1);
    await ctx.db.insert("comma_presence", { conversationId: c, peerTyping: true, updatedAt: 1, expiresAt: 10 });
    await ctx.db.insert("comma_bridge_state", { key: "mini", privateApi: true, suggestions: true, reactionSuggestions: true, whisperAvailable: false, whisperDetail: "no model", lastSeenAt: 1 });
    await ctx.db.insert("comma_uploads", { storageId, filename: "photo.jpg", mimeType: "image/jpeg", totalBytes: 5, createdAt: 1 });
  });
  await as.mutation(api.comma.outbox.enqueue, { clientKey: "search", conversationId: c, payload: send });
  expect(await t.run((ctx) => ctx.db.query("comma_messages").withSearchIndex("search_text", (q) => q.search("text", "hello").eq("isFromMe", true)).collect())).toHaveLength(1);
});

describe("agent chats follow the conversation", () => {
  type Chat = Partial<Doc<"comma_agent_chats">> & Pick<Doc<"comma_agent_chats">, "state">;
  async function chats(t: T, c: Id<"comma_conversations">, rows: Chat[]) {
    return await t.run(async (ctx) => Promise.all(rows.map((row) =>
      ctx.db.insert("comma_agent_chats", { conversationId: c, model: "claude-opus-5-5", effort: "high", createdAt: 1, updatedAt: 1, ...row }))));
  }
  const rows = (t: T, ids: Id<"comma_agent_chats">[]) => t.run(async (ctx) => Promise.all(ids.map((id) => ctx.db.get(id))));
  const commands = (t: T) => t.run(async (ctx) => (await ctx.db.query("comma_agent_commands").collect()).map(({ chatId, command }) => [chatId, command.kind]));
  const withLastMessage = (t: T, c: Id<"comma_conversations">) => t.run((ctx) => ctx.db.patch(c, {
    lastMessage: { guid: "m", text: "hi", dateCreated: 1, isFromMe: false, senderName: null, hasAttachments: false },
  }));

  test("settling a conversation settles a working, a waiting and an idle chat, stopping only the waiting one and closing only the idle one", async () => {
    const { t, as, c } = await setup();
    const [working, waiting, idle] = await chats(t, c, [
      { state: "running", sessionId: "s-working" }, { state: "waiting_input", sessionId: "s-waiting" }, { state: "idle", sessionId: "s-idle" },
    ]);
    const question = await t.run((ctx) => ctx.db.insert("comma_agent_items", { chatId: waiting!, key: "q", ordinal: 1, createdAt: 1, updatedAt: 1,
      entry: { kind: "question", requestId: "q", status: "pending", questions: [{ question: "Which?", multiSelect: false, options: [] }] } }));
    await withLastMessage(t, c);
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "settle-1", conversationId: c, payload: { kind: "settle", messageGuid: "m" } });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "settle-1", conversationId: c, payload: { kind: "settle", messageGuid: "m" } });
    const settled = await rows(t, [working!, waiting!, idle!]);
    expect(settled.map((chat) => [chat?.state, chat?.settledWithConversation])).toEqual([["running", true], ["waiting_input", true], ["idle", true]]);
    expect(await commands(t)).toEqual([[waiting, "stop"], [idle, "close"]]);
    expect((await t.run((ctx) => ctx.db.get(question)))?.entry).toMatchObject({ status: "cancelled" });
  });

  test("un-settling reopens exactly the chats the latest conversation settle closed", async () => {
    const { t, as, c } = await setup();
    const [own, earlier, latest, open] = await chats(t, c, [
      { state: "idle", settledAt: 50, settledWithConversation: false },
      { state: "idle", settledAt: 60, settledWithConversation: true },
      { state: "idle" }, { state: "idle" },
    ]);
    await withLastMessage(t, c);
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "settle", conversationId: c, payload: { kind: "settle" } });
    await t.run((ctx) => ctx.db.patch(open!, { settledAt: undefined, settledWithConversation: undefined }));
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "unsettle", conversationId: c, payload: { kind: "unsettle" } });
    const [ownRow, earlierRow, latestRow, openRow] = await rows(t, [own!, earlier!, latest!, open!]);
    expect([ownRow?.settledAt, earlierRow?.settledAt]).toEqual([50, 60]);
    expect(latestRow).not.toHaveProperty("settledAt");
    expect(latestRow).not.toHaveProperty("settledWithConversation");
    expect(openRow).not.toHaveProperty("settledAt");
  });

  test("undoing a settle that closed no chat leaves an earlier settle's chat settled", async () => {
    const { t, as, c } = await setup();
    const [monday] = await chats(t, c, [{ state: "idle" }]);
    await withLastMessage(t, c);
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "settle-monday", conversationId: c, payload: { kind: "settle" } });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "settle-tuesday", conversationId: c, payload: { kind: "settle" } });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "undo-tuesday", conversationId: c, payload: { kind: "unsettle" } });
    expect((await rows(t, [monday!]))[0]?.settledAt, "Monday's chat stays settled").toEqual(expect.any(Number));
  });

  test("a conversation's agent chats settle and reopen on their own, with no bridge command", async () => {
    const { t, as, c } = await setup();
    const [own, waiting, idle] = await chats(t, c, [
      { state: "idle", settledAt: 50, settledWithConversation: false }, { state: "waiting_input" }, { state: "idle", sessionId: "s-idle" },
    ]);
    await as.mutation(api.comma.agent.settleConversationAgents, { conversationId: c });
    expect((await rows(t, [own!, waiting!, idle!])).map((chat) => [chat?.settledAt !== undefined, chat?.settledWithConversation]))
      .toEqual([[true, false], [true, true], [true, true]]);
    expect(await commands(t)).toEqual([[waiting, "stop"], [idle, "close"]]);
    await as.mutation(api.comma.agent.reopenConversationAgents, { conversationId: c });
    const [ownRow, waitingRow, idleRow] = await rows(t, [own!, waiting!, idle!]);
    expect(ownRow?.settledAt, "a chat the pane settled stays settled").toBe(50);
    expect([waitingRow, idleRow].map((chat) => chat?.settledAt)).toEqual([undefined, undefined]);
    expect(await t.run((ctx) => ctx.db.query("comma_outbox").collect())).toEqual([]);
    await expect(t.mutation(api.comma.agent.settleConversationAgents, { conversationId: c })).rejects.toThrow("Unauthorized");
    await expect(t.mutation(api.comma.agent.reopenConversationAgents, { conversationId: c })).rejects.toThrow("Unauthorized");
  });

  test("sending an agent draft settles its chat, after an edit too; clearing the composer does not", async () => {
    const { t, as, c } = await setup();
    const [edited, cleared] = await chats(t, c, [{ state: "idle" }, { state: "idle" }]);
    const draft = (chatId: Id<"comma_agent_chats">) => t.mutation(internal.comma.agent.agentDraft, { chatId, conversationId: c, itemKey: `d-${chatId}`, text: "On my way" });

    await draft(cleared!);
    await as.mutation(api.comma.drafts.setDraft, { conversationId: c, text: "" });
    await as.mutation(api.comma.drafts.setDraft, { conversationId: c, text: "my own words" });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "s1", conversationId: c, payload: { kind: "send", text: "my own words" } });

    await as.mutation(api.comma.drafts.setDraft, { conversationId: c, text: "" });
    await draft(edited!);
    await as.mutation(api.comma.drafts.setDraft, { conversationId: c, text: "On my way, 10 min" });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "s2", conversationId: c, payload: { kind: "send", text: "On my way, 10 min" } });

    const [editedRow, clearedRow] = await rows(t, [edited!, cleared!]);
    expect(editedRow).toMatchObject({ settledAt: expect.any(Number), settledWithConversation: false });
    expect(clearedRow).not.toHaveProperty("settledAt");
    expect(await as.query(api.comma.queries.getDraft, { conversationId: c })).toBeNull();
  });

  test("sending a drafted attachment settles the chat that drafted it", async () => {
    const { t, as, c } = await setup();
    const [chatId] = await chats(t, c, [{ state: "idle", sessionId: "s1" }]);
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["png"], { type: "image/png" })));
    await t.mutation(internal.comma.drafts.recordUpload, { storageId, filename: "a.png", mimeType: "image/png" });
    await t.mutation(internal.comma.agent.agentDraft, { chatId: chatId!, conversationId: c, itemKey: "d", text: "", attachments: [storageId] });
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "a1", conversationId: c,
      payload: { kind: "sendAttachment", storageId, filename: "a.png", mimeType: "image/png", isAudioMessage: false } });
    expect((await rows(t, [chatId!]))[0]).toMatchObject({ settledAt: expect.any(Number) });
    expect(await commands(t)).toEqual([[chatId, "close"]]);
  });
});

describe("react remove", () => {
  test("a confirmed removal drops my tapback even though the Mac sends no removal row", async () => {
    const { t, as, c } = await setup();
    const base = { conversationId: c, chatGuid: "iMessage;-;+15550001111", service: "iMessage" as const, error: 0, edited: false,
      retracted: false, reactions: [], isGroupEvent: false, mentions: [], attachmentGuids: [], text: "" };
    await t.mutation(internal.comma.internal.upsertMessages, { messages: [
      { ...base, guid: "target", dateCreated: 1, isFromMe: false, isTapback: false, text: "hi", sourceVersion: 1000 },
      { ...base, guid: "mine", dateCreated: 2, isFromMe: true, isTapback: true, tapbackTargetGuid: "target",
        tapback: { reaction: "like", remove: false, targetGuid: "target" }, sourceVersion: 2000 },
      { ...base, guid: "theirs", dateCreated: 3, isFromMe: false, isTapback: true, tapbackTargetGuid: "target",
        sender: { address: "+15550001111", name: null }, tapback: { reaction: "like", remove: false, targetGuid: "target" }, sourceVersion: 3000 },
    ] });
    const reactions = () => t.run(async (ctx) => {
      const target = await ctx.db.query("comma_messages").withIndex("by_guid", (q) => q.eq("guid", "target")).unique();
      return target ? await reactionsOf(ctx, target) : [];
    });
    expect((await reactions()).map((r) => r.isFromMe)).toEqual([true, false]);
    await as.mutation(api.comma.outbox.enqueue, { clientKey: "r", conversationId: c, payload: { kind: "react", messageGuid: "target", reaction: "like", remove: true } });
    const [claim] = await t.mutation(internal.comma.outbox.claimOutbox, { now: 1, leaseMs: 1000, limit: 10, lane: "imessage" });
    await t.mutation(internal.comma.outbox.completeOutbox, { clientKey: "r", claimToken: claim.claimToken!, status: "sent" });
    expect((await reactions()).map((r) => r.isFromMe)).toEqual([false]);
  });

});
