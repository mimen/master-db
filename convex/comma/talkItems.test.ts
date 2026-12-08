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
  const upsert = (itemId: string, to: { conversationId?: Id<"comma_conversations">; address?: string; chatGuid?: string }, extra: { due?: string; points?: string[]; bot?: string } = {}) =>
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

test("upsert rejects a bad due, an empty why or id, an unknown target, and close an unknown item", async () => {
  const w = await world();
  await expect(w.upsert("A-1", { address: ALEX }, { due: "12/08/2026" })).rejects.toThrow("YYYY-MM-DD");
  await expect(w.upsert("A-1", { address: ALEX }, { due: "2026-02-31" })).rejects.toThrow("YYYY-MM-DD");
  await expect(w.upsert("A-1", { address: ALEX }, { due: "2026-02-29" })).rejects.toThrow("YYYY-MM-DD");
  await expect(w.upsert("A-1", { address: ALEX }, { due: "2026-04-31" })).rejects.toThrow("YYYY-MM-DD");
  expect(await w.upsert("leap", { address: ALEX }, { due: "2024-02-29" })).toMatchObject({ created: true });
  await expect(w.upsert(" ", { address: ALEX })).rejects.toThrow("required");
  await expect(w.t.mutation(internal.comma.talkItems.upsert, { bot: "uw27", itemId: "A-1", to: { address: ALEX }, why: " " })).rejects.toThrow("why");
  await expect(w.upsert("A-1", { address: "+15550004444" })).rejects.toThrow("No conversation");
  await expect(w.t.mutation(internal.comma.talkItems.close, { bot: "uw27", itemId: "nope" })).rejects.toThrow("No talk item");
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
  await expect(w.t.query(api.comma.talkItems.forConversation, { conversationId: w.ids.group })).rejects.toThrow("Unauthorized");
  await expect(w.t.mutation(api.comma.talkItems.markDone, { ids: [] })).rejects.toThrow("Unauthorized");
});
