import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ALLOWED_EMAIL } from "../_lib/authed";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { namePerson } from "./testModules.vitest";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);
const ALEX = "+15550001111";
const ALEX_EMAIL = "alex@example.com";
const STRANGER = "+15550009999";
afterEach(() => vi.restoreAllMocks());

const conversation = (key: string, chatGuid: string, participants: string[], lastMessageAt: number) => ({
  conversationKey: key, chats: [{ chatGuid, lastMessageAt }], displayName: key, isGroup: participants.length > 1,
  participants: participants.map((address) => ({ address, name: null })), isSpam: false, hasGroupPhoto: false, lastMessageAt,
});

async function world() {
  const t = convexTest(schema, modules);
  const map = await t.mutation(internal.comma.internal.upsertConversations, { conversations: [
    conversation(`dm:${ALEX}`, `iMessage;-;${ALEX}`, [ALEX], 10),
    conversation(`dm:${ALEX_EMAIL}`, `iMessage;-;${ALEX_EMAIL}`, [ALEX_EMAIL], 20),
    conversation("group:crew", "iMessage;+;chat1", [ALEX, STRANGER], 30),
    conversation(`dm:${STRANGER}`, `iMessage;-;${STRANGER}`, [STRANGER], 40),
  ] });
  const personId = await t.run(async (ctx) => {
    const id = await namePerson(ctx, ALEX, "Alex Rivera");
    await ctx.db.patch(id, { normalized_emails: [ALEX_EMAIL] });
    await ctx.db.insert("identities", { person_id: id, kind: "email", value: ALEX_EMAIL, normalized: ALEX_EMAIL, source: "manual",
      is_self: false, message_count: 0, chat_count: 0, created_at: "x", updated_at: "x" });
    return id;
  });
  const ids = {
    alexPhone: map[`iMessage;-;${ALEX}`]!, alexEmail: map[`iMessage;-;${ALEX_EMAIL}`]!,
    group: map["iMessage;+;chat1"]!, stranger: map[`iMessage;-;${STRANGER}`]!,
  };
  const as = t.withIdentity({ email: ALLOWED_EMAIL });
  const upsert = (
    itemId: string,
    to: { conversationId?: Id<"comma_conversations">; address?: string; chatGuid?: string; personId?: Id<"people"> },
    extra: { due?: string; points?: string[]; bot?: string } = {},
  ) =>
    t.mutation(internal.comma.talkItems.upsert, { bot: extra.bot ?? "uw27", itemId, to, why: `why ${itemId}`, ...extra });
  return { t, as, personId, ids, upsert };
}

test("upsert is keyed by bot and item id, and upserting a closed item reopens it", async () => {
  const w = await world();
  const first = await w.upsert("A-1", { address: ALEX }, { due: "2026-12-08" });
  expect(first).toMatchObject({ created: true, personId: w.personId });
  expect(await w.t.mutation(internal.comma.talkItems.close, { bot: "uw27", itemId: "A-1" })).toEqual({ closed: true });
  expect(await w.t.mutation(internal.comma.talkItems.close, { bot: "uw27", itemId: "A-1" })).toEqual({ closed: false });
  expect((await w.as.query(api.comma.talkItems.forConversation, { conversationId: w.ids.alexPhone })).items).toEqual([]);

  const again = await w.upsert("A-1", { address: ALEX }, { points: ["one"] });
  expect(again).toMatchObject({ id: first.id, created: false });
  const rows = await w.t.run((ctx) => ctx.db.query("comma_talk_items").collect());
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ why: "why A-1", points: ["one"] });
  expect(Object.keys(rows[0]!).filter((key) => ["doneAt", "doneBy", "due"].includes(key))).toEqual([]);
});

test("close is idempotent on missing, open, and already-closed items", async () => {
  const w = await world();
  expect(await w.t.mutation(internal.comma.talkItems.close, { bot: "uw27", itemId: "nope" })).toEqual({ closed: false, missing: true });

  await w.upsert("A-1", { address: ALEX });
  expect(await w.t.mutation(internal.comma.talkItems.close, { bot: "acc", itemId: "A-1" })).toEqual({ closed: false, missing: true });
  expect(await w.t.mutation(internal.comma.talkItems.close, { bot: "uw27", itemId: "A-1" })).toEqual({ closed: true });
  expect(await w.t.mutation(internal.comma.talkItems.close, { bot: "uw27", itemId: "A-1" })).toEqual({ closed: false });
});

test("upsert rejects a bad due, an empty why or id, and an unknown target", async () => {
  const w = await world();
  await expect(w.upsert("A-1", { address: ALEX }, { due: "12/08/2026" })).rejects.toThrow("YYYY-MM-DD");
  await expect(w.upsert("A-1", { address: ALEX }, { due: "2026-02-31" })).rejects.toThrow("YYYY-MM-DD");
  await expect(w.upsert("A-1", { address: ALEX }, { due: "2026-02-29" })).rejects.toThrow("YYYY-MM-DD");
  await expect(w.upsert("A-1", { address: ALEX }, { due: "2026-04-31" })).rejects.toThrow("YYYY-MM-DD");
  expect(await w.upsert("leap", { address: ALEX }, { due: "2024-02-29" })).toMatchObject({ created: true });
  await expect(w.upsert(" ", { address: ALEX })).rejects.toThrow("required");
  await expect(w.t.mutation(internal.comma.talkItems.upsert, { bot: "uw27", itemId: "A-1", to: { address: ALEX }, why: " " })).rejects.toThrow("why");
  await expect(w.upsert("A-1", { address: "+15550004444" })).rejects.toThrow("No conversation");
});

test("a one-to-one with a known person targets the person; a group or unknown handle targets the conversation", async () => {
  const w = await world();
  const targetOf = ({ personId, conversationId }: { personId?: Id<"people">; conversationId?: Id<"comma_conversations"> }) => ({ personId, conversationId });
  expect(targetOf(await w.upsert("P", { conversationId: w.ids.alexEmail }))).toEqual({ personId: w.personId, conversationId: undefined });
  expect(targetOf(await w.upsert("G", { chatGuid: "iMessage;+;chat1" }))).toEqual({ conversationId: w.ids.group, personId: undefined });
  expect(targetOf(await w.upsert("S", { address: STRANGER }))).toEqual({ conversationId: w.ids.stranger, personId: undefined });

  const whys = async (conversationId: Id<"comma_conversations">) =>
    (await w.as.query(api.comma.talkItems.forConversation, { conversationId })).items.map((item) => item.itemId);
  expect(await whys(w.ids.alexPhone)).toEqual(["P"]);
  expect(await whys(w.ids.alexEmail)).toEqual(["P"]);
  expect(await whys(w.ids.group)).toEqual(["G"]);
  expect(await whys(w.ids.stranger)).toEqual(["S"]);
});

test("forConversation orders earliest due first, undated last by age, and flags an agent draft", async () => {
  const w = await world();
  const clock = vi.spyOn(Date, "now");
  clock.mockReturnValue(1000);
  await w.upsert("undated-old", { address: ALEX });
  clock.mockReturnValue(2000);
  await w.upsert("later", { address: ALEX }, { due: "2026-12-20" });
  await w.upsert("undated-new", { address: ALEX });
  await w.upsert("overdue", { address: ALEX }, { due: "2026-11-01", bot: "acc" });
  clock.mockRestore();

  const strip = await w.as.query(api.comma.talkItems.forConversation, { conversationId: w.ids.alexPhone });
  expect(strip.items.map((item) => item.itemId)).toEqual(["overdue", "later", "undated-old", "undated-new"]);
  expect(strip.items[0]).toMatchObject({ bot: "acc", why: "why overdue", due: "2026-11-01" });
  expect(strip.hasAgentDraft).toBe(false);

  await w.t.mutation(internal.comma.drafts.prepareDraft, { conversationId: w.ids.alexPhone, text: "hey" });
  expect((await w.as.query(api.comma.talkItems.forConversation, { conversationId: w.ids.alexPhone })).hasAgentDraft).toBe(true);
  expect((await w.as.query(api.comma.talkItems.forConversation, { conversationId: w.ids.alexEmail })).hasAgentDraft).toBe(false);
});

test("items written for a person who was later merged away still show on the survivor", async () => {
  const w = await world();
  await w.upsert("before-merge", { address: ALEX });
  const survivor = await w.t.run(async (ctx) => {
    const id = await ctx.db.insert("people", { display_name: "Alex R", normalized_phones: [ALEX], normalized_emails: [ALEX_EMAIL],
      identity_count: 2, message_count: 0, is_self: false, auto_clustered: false, created_at: "x", updated_at: "x" });
    await ctx.db.patch(w.personId, { merged_into: id });
    for (const identity of await ctx.db.query("identities").collect()) await ctx.db.patch(identity._id, { person_id: id });
    return id;
  });
  expect(await w.upsert("after-merge", { address: ALEX })).toMatchObject({ personId: survivor });
  const strip = await w.as.query(api.comma.talkItems.forConversation, { conversationId: w.ids.alexPhone });
  expect(strip.items.map((item) => item.itemId).sort()).toEqual(["after-merge", "before-merge"]);
  expect(await w.as.query(api.comma.talkItems.listOpen, {})).toEqual([
    expect.objectContaining({ conversationId: w.ids.alexEmail, count: 2 }),
  ]);
});

test("listOpen puts a person's items on their newest one-to-one and a group's on the group", async () => {
  const w = await world();
  await w.upsert("A", { address: ALEX }, { due: "2026-12-09" });
  await w.upsert("B", { address: ALEX_EMAIL }, { due: "2026-12-03", bot: "acc" });
  await w.upsert("C", { address: ALEX });
  await w.upsert("G", { chatGuid: "iMessage;+;chat1" });

  const open = await w.as.query(api.comma.talkItems.listOpen, {});
  expect(open).toHaveLength(2);
  expect(open).toContainEqual({ conversationId: w.ids.alexEmail, count: 3, due: "2026-12-03", why: "why B", bots: ["acc", "uw27"] });
  expect(open).toContainEqual({ conversationId: w.ids.group, count: 1, why: "why G", bots: ["uw27"] });
});

test("a person with no iMessage one-to-one lists on the conversation the item was written to", async () => {
  const w = await world();
  const { personId } = await w.upsert("A", { address: ALEX });
  await w.t.run(async (ctx) => {
    for (const id of [w.ids.alexEmail]) {
      for (const alias of await ctx.db.query("comma_chat_aliases").withIndex("by_conversationId", (q) => q.eq("conversationId", id)).collect()) await ctx.db.delete(alias._id);
      await ctx.db.delete(id);
    }
  });
  await w.t.run(async (ctx) => ctx.db.patch(w.ids.alexPhone, { conversationKey: "im:D1" }));
  expect(await w.as.query(api.comma.talkItems.listOpen, {})).toEqual([expect.objectContaining({ conversationId: w.ids.alexPhone })]);
  expect(await w.t.query(internal.comma.talkItems.listForBot, { bot: "uw27" })).toEqual([expect.objectContaining({ itemId: "A", personId })]);
});

test("markDone closes the items as Milad, and listForBot shows them for 14 days", async () => {
  const w = await world();
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000_000);
  await w.upsert("A", { address: ALEX });
  await w.upsert("B", { address: ALEX });
  await w.upsert("other-bot", { address: ALEX }, { bot: "acc" });
  const strip = await w.as.query(api.comma.talkItems.forConversation, { conversationId: w.ids.alexPhone });
  await w.as.mutation(api.comma.talkItems.markDone, { ids: strip.items.filter((item) => item.bot === "uw27").map((item) => item._id) });
  expect((await w.as.query(api.comma.talkItems.forConversation, { conversationId: w.ids.alexPhone })).items.map((item) => item.itemId)).toEqual(["other-bot"]);

  const listed = await w.t.query(internal.comma.talkItems.listForBot, { bot: "uw27" });
  expect(listed.map(({ itemId, doneBy, doneAt }) => ({ itemId, doneBy, doneAt }))).toEqual([
    { itemId: "A", doneBy: "milad", doneAt: 1_000_000_000 },
    { itemId: "B", doneBy: "milad", doneAt: 1_000_000_000 },
  ]);
  clock.mockReturnValue(1_000_000_000 + 15 * 24 * 60 * 60_000);
  expect(await w.t.query(internal.comma.talkItems.listForBot, { bot: "uw27" })).toEqual([]);
});

test("the public functions reject callers who are not Milad", async () => {
  const w = await world();
  await expect(w.t.query(api.comma.talkItems.listOpen, {})).rejects.toThrow("Unauthorized");
  await expect(w.t.query(api.comma.talkItems.listOpenPeople, {})).rejects.toThrow("Unauthorized");
  await expect(w.t.query(api.comma.talkItems.forConversation, { conversationId: w.ids.group })).rejects.toThrow("Unauthorized");
  await expect(w.t.mutation(api.comma.talkItems.markDone, { ids: [] })).rejects.toThrow("Unauthorized");
});

test("upsert by address falls back to a person with no conversation and lists them in listOpenPeople only", async () => {
  const w = await world();
  const SAM = "+15550002222";
  const SAM_EMAIL = "sam@example.com";
  const samId = await w.t.run(async (ctx) => {
    const id = await namePerson(ctx, SAM, "Sam Park");
    await ctx.db.patch(id, { normalized_emails: [SAM_EMAIL] });
    await ctx.db.insert("identities", {
      person_id: id, kind: "email", value: SAM_EMAIL, normalized: SAM_EMAIL, source: "manual",
      is_self: false, message_count: 0, chat_count: 0, created_at: "x", updated_at: "x",
    });
    return id;
  });

  const result = await w.upsert("S-1", { address: SAM }, { due: "2026-12-28", points: ["Intro"] });
  expect(result).toMatchObject({ created: true, personId: samId });
  expect(result.conversationId).toBeUndefined();

  const row = await w.t.run((ctx) => ctx.db.get(result.id));
  expect(row?.writtenTo).toBeUndefined();
  expect(row?.personId).toBe(samId);

  expect(await w.as.query(api.comma.talkItems.listOpen, {})).toEqual([]);
  expect(await w.as.query(api.comma.talkItems.listOpenPeople, {})).toEqual([
    {
      personId: samId,
      displayName: "Sam Park",
      phone: SAM,
      email: SAM_EMAIL,
      count: 1,
      due: "2026-12-28",
      why: "why S-1",
      bots: ["uw27"],
      items: [{ _id: result.id, bot: "uw27", itemId: "S-1", why: "why S-1", points: ["Intro"], due: "2026-12-28" }],
    },
  ]);
});

test("upsert by personId works for a contact with no conversation and uses primary_handle fallbacks", async () => {
  const w = await world();
  const patId = await w.t.run(async (ctx) => {
    return await ctx.db.insert("people", {
      primary_handle: "pat@example.com",
      normalized_phones: ["+15550003333"],
      normalized_emails: ["other@example.com", "pat@example.com"],
      identity_count: 2, message_count: 0, is_self: false, auto_clustered: false, created_at: "x", updated_at: "x",
    });
  });

  const res = await w.upsert("P-1", { personId: patId });
  expect(res).toMatchObject({ created: true, personId: patId });
  const row = await w.t.run((ctx) => ctx.db.get(res.id));
  expect(row?.writtenTo).toBeUndefined();

  expect(await w.as.query(api.comma.talkItems.listOpen, {})).toEqual([]);
  expect(await w.as.query(api.comma.talkItems.listOpenPeople, {})).toEqual([
    {
      personId: patId,
      displayName: "pat@example.com",
      phone: "+15550003333",
      email: "pat@example.com",
      count: 1,
      why: "why P-1",
      bots: ["uw27"],
      items: [{ _id: res.id, bot: "uw27", itemId: "P-1", why: "why P-1" }],
    },
  ]);
});

test("upsert by personId for a person with a DM sets writtenTo to their newest DM and lists in listOpen only", async () => {
  const w = await world();
  const res = await w.upsert("A-DM", { personId: w.personId }, { due: "2026-12-24" });
  expect(res).toMatchObject({ created: true, personId: w.personId });

  const row = await w.t.run((ctx) => ctx.db.get(res.id));
  expect(row?.writtenTo).toBe(w.ids.alexEmail);

  expect(await w.as.query(api.comma.talkItems.listOpen, {})).toEqual([
    { conversationId: w.ids.alexEmail, count: 1, due: "2026-12-24", why: "why A-DM", bots: ["uw27"] },
  ]);
  expect(await w.as.query(api.comma.talkItems.listOpenPeople, {})).toEqual([]);
});

test("forConversation still returns new open items after more than 100 closed items exist for the same person", async () => {
  const w = await world();
  await w.t.run(async (ctx) => {
    for (let i = 0; i < 105; i++) {
      await ctx.db.insert("comma_talk_items", {
        bot: "uw27", itemId: `closed-${i}`, personId: w.personId, why: `done ${i}`,
        doneAt: 1000 + i, doneBy: "milad", updatedAt: 1000 + i,
      });
    }
  });
  await w.upsert("OPEN-106", { personId: w.personId }, { due: "2026-12-29" });
  const strip = await w.as.query(api.comma.talkItems.forConversation, { conversationId: w.ids.alexEmail });
  expect(strip.items.map((item) => item.itemId)).toEqual(["OPEN-106"]);
});

test("creating a DM conversation later moves a person-only talk item from listOpenPeople to listOpen and forConversation", async () => {
  const w = await world();
  const JORDAN = "+15550005555";
  const jordanId = await w.t.run((ctx) => namePerson(ctx, JORDAN, "Jordan Lee"));
  const res = await w.upsert("J-1", { personId: jordanId }, { due: "2026-12-26" });

  expect(await w.as.query(api.comma.talkItems.listOpenPeople, {})).toEqual([
    expect.objectContaining({ personId: jordanId, displayName: "Jordan Lee", phone: JORDAN, count: 1 }),
  ]);
  expect(await w.as.query(api.comma.talkItems.listOpen, {})).toEqual([]);

  const map = await w.t.mutation(internal.comma.internal.upsertConversations, {
    conversations: [conversation(`dm:${JORDAN}`, `iMessage;-;${JORDAN}`, [JORDAN], 100)],
  });
  const jordanDmId = map[`iMessage;-;${JORDAN}`]!;

  expect(await w.as.query(api.comma.talkItems.listOpenPeople, {})).toEqual([]);
  expect(await w.as.query(api.comma.talkItems.listOpen, {})).toEqual([
    { conversationId: jordanDmId, count: 1, due: "2026-12-26", why: "why J-1", bots: ["uw27"] },
  ]);
  expect(await w.as.query(api.comma.talkItems.forConversation, { conversationId: jordanDmId })).toEqual({
    hasAgentDraft: false,
    items: [{ _id: res.id, bot: "uw27", itemId: "J-1", why: "why J-1", due: "2026-12-26" }],
  });
});

test("markDone on a person-only talk item removes it from listOpenPeople and records doneBy milad in listForBot", async () => {
  const w = await world();
  const clock = vi.spyOn(Date, "now").mockReturnValue(2_000_000_000);
  const caseyId = await w.t.run((ctx) => namePerson(ctx, "+15550006666", "Casey Kim"));
  const res = await w.upsert("C-1", { personId: caseyId });

  expect(await w.as.query(api.comma.talkItems.listOpenPeople, {})).toHaveLength(1);
  await w.as.mutation(api.comma.talkItems.markDone, { ids: [res.id] });

  expect(await w.as.query(api.comma.talkItems.listOpenPeople, {})).toEqual([]);
  expect(await w.t.query(internal.comma.talkItems.listForBot, { bot: "uw27" })).toEqual([
    expect.objectContaining({ itemId: "C-1", personId: caseyId, doneBy: "milad", doneAt: 2_000_000_000 }),
  ]);
  clock.mockRestore();
});

test("merged person-only talk items resolve to the canonical live person and combine cleanly in listOpenPeople", async () => {
  const w = await world();
  const OLD_PHONE = "+15550007777";
  const NEW_PHONE = "+15550007778";
  const oldId = await w.t.run((ctx) => namePerson(ctx, OLD_PHONE, "Taylor Old"));
  const first = await w.upsert("T-1", { personId: oldId }, { due: "2026-12-30", bot: "uw27" });

  const survivorId = await w.t.run(async (ctx) => {
    const id = await ctx.db.insert("people", {
      display_name: "Taylor Survivor",
      primary_handle: NEW_PHONE,
      normalized_phones: [OLD_PHONE, NEW_PHONE],
      normalized_emails: ["taylor@example.com"],
      identity_count: 2, message_count: 0, is_self: false, auto_clustered: false, created_at: "x", updated_at: "x",
    });
    await ctx.db.patch(oldId, { merged_into: id });
    return id;
  });

  const second = await w.upsert("T-2", { personId: oldId }, { due: "2026-12-23", bot: "acc" });
  expect(second).toMatchObject({ created: true, personId: survivorId });

  expect(await w.as.query(api.comma.talkItems.listOpenPeople, {})).toEqual([
    {
      personId: survivorId,
      displayName: "Taylor Survivor",
      phone: NEW_PHONE,
      email: "taylor@example.com",
      count: 2,
      due: "2026-12-23",
      why: "why T-2",
      bots: ["acc", "uw27"],
      items: [
        { _id: second.id, bot: "acc", itemId: "T-2", why: "why T-2", due: "2026-12-23" },
        { _id: first.id, bot: "uw27", itemId: "T-1", why: "why T-1", due: "2026-12-30" },
      ],
    },
  ]);
});

test("upsert rejects unknown address, unknown personId, or multiple target fields clearly", async () => {
  const w = await world();
  const deletedId = await w.t.run(async (ctx) => {
    const id = await namePerson(ctx, "+15550008888", "Ghost");
    await ctx.db.delete(id);
    return id;
  });

  await expect(w.upsert("U-1", { address: "+15550004444" })).rejects.toThrow("No conversation or person");
  await expect(w.upsert("U-2", { personId: deletedId })).rejects.toThrow(`No person for ${deletedId}`);
  await expect(w.upsert("U-3", { address: ALEX, personId: w.personId })).rejects.toThrow("exactly one");
});

test("deleted writtenTo conversation is ignored in listOpen and resurfaces the person in listOpenPeople", async () => {
  const w = await world();
  const SOLO = "+15550006666";
  const soloPerson = await w.t.run((ctx) => namePerson(ctx, SOLO, "Solo Contact"));
  const map = await w.t.mutation(internal.comma.internal.upsertConversations, {
    conversations: [conversation(`dm:${SOLO}`, `iMessage;-;${SOLO}`, [SOLO], 50)],
  });
  const soloConv = map[`iMessage;-;${SOLO}`]!;
  await w.upsert("S-1", { conversationId: soloConv });
  await w.t.run(async (ctx) => {
    await ctx.db.delete(soloConv);
  });
  expect((await w.as.query(api.comma.talkItems.listOpen, {})).map((e) => e.conversationId)).not.toContain(soloConv);
  expect((await w.as.query(api.comma.talkItems.listOpenPeople, {})).map((e) => e.personId)).toContain(soloPerson);
});
