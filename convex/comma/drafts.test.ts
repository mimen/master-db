import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";

import { PROFILES } from "../../apps/imsg/shared/platform-profile";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ALLOWED_EMAIL } from "../_lib/authed";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { draftOwner } from "./drafts";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);
afterEach(() => vi.restoreAllMocks());

async function setup() {
  const t = convexTest(schema, modules);
  const userId = await t.run((ctx) => ctx.db.insert("users", { email: ALLOWED_EMAIL }));
  const conversationId = await t.run((ctx) => ctx.db.insert("comma_conversations", {
    platform: "imessage",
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
  }));
  return { t, as: t.withIdentity({ subject: `${userId}|session` }), conversationId };
}

test("upserts one draft and the last write gets the server timestamp", async () => {
  const { t, as, conversationId } = await setup();
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "first" });
  const first = await as.query(api.comma.queries.getDraft, { conversationId });
  expect(first).toMatchObject({ text: "first", updatedAt: 1000 });
  clock.mockReturnValue(2000);
  await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "second" });
  const second = await as.query(api.comma.queries.getDraft, { conversationId });
  expect(second).toMatchObject({ _id: first?._id, text: "second", updatedAt: 2000 });
  expect(await t.run((ctx) => ctx.db.query("comma_drafts").collect())).toHaveLength(1);
});

test("empty text and explicit clear delete the row, including repeated clears", async () => {
  const { as, conversationId } = await setup();
  for (const clear of [
    () => as.mutation(api.comma.drafts.setDraft, { conversationId, text: "" }),
    () => as.mutation(api.comma.drafts.clearDraft, { conversationId }),
  ]) {
    await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "draft" });
    await clear();
    await clear();
    expect(await as.query(api.comma.queries.getDraft, { conversationId })).toBeNull();
  }
});

test("draft reads and writes reject unauthenticated and disallowed users", async () => {
  const { t, conversationId } = await setup();
  const otherId = await t.run((ctx) => ctx.db.insert("users", { email: "other@example.com" }));
  for (const caller of [t, t.withIdentity({ subject: `${otherId}|session` })]) {
    await expect(caller.mutation(api.comma.drafts.setDraft, { conversationId, text: "no" })).rejects.toThrow("Unauthorized");
    await expect(caller.mutation(api.comma.drafts.clearDraft, { conversationId })).rejects.toThrow("Unauthorized");
    await expect(caller.query(api.comma.queries.getDraft, { conversationId })).rejects.toThrow("Unauthorized");
  }
});

test("only a new send clears its conversation draft, retries preserve the next draft", async () => {
  const { as, conversationId } = await setup();
  await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "draft" });
  await as.mutation(api.comma.outbox.enqueue, {
    clientKey: "pin", conversationId, payload: { kind: "pin", value: true },
  });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ text: "draft" });
  const args = { clientKey: "send", conversationId, payload: { kind: "send" as const, text: "draft" } };
  await as.mutation(api.comma.outbox.enqueue, args);
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toBeNull();
  await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "next" });
  await as.mutation(api.comma.outbox.enqueue, args);
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ text: "next" });
});

test("a send queued while offline leaves the draft typed after it", async () => {
  const { as, conversationId } = await setup();
  await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "typed after the send" });
  await as.mutation(api.comma.outbox.enqueue, { clientKey: "offline", conversationId, payload: { kind: "send", text: "sent while offline" } });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ text: "typed after the send" });
});

async function stored(t: Awaited<ReturnType<typeof setup>>["t"], filename = "photo.png", mimeType = "image/png") {
  return await t.action(internal.comma.drafts.storeAttachment, { filename, mimeType, base64: btoa("png-bytes") });
}

test("storeAttachment stores the bytes and finalizes the upload the send path checks", async () => {
  const { t } = await setup();
  const { storageId, size } = await stored(t);
  expect(size).toBe(9);
  const upload = await t.run((ctx) => ctx.db.query("comma_uploads").withIndex("by_storageId", (q) => q.eq("storageId", storageId)).unique());
  expect(upload).toMatchObject({ filename: "photo.png", mimeType: "image/png", totalBytes: 9 });
  expect(await t.run(async (ctx) => await (await ctx.storage.get(storageId))?.text())).toBe("png-bytes");
  await expect(t.action(internal.comma.drafts.storeAttachment, { filename: "x", mimeType: "text/plain", base64: "" })).rejects.toThrow("empty");
});

test("prepareDraft resolves a conversation by phone in any format, chatGuid, or id", async () => {
  const { t, as } = await setup();
  const conversationId = await t.run((ctx) => ctx.db.insert("comma_conversations", {
    platform: "imessage", conversationKey: "dm:+14155552671", primaryChatGuid: "iMessage;-;+14155552671", chatGuids: ["iMessage;-;+14155552671"],
    displayName: "Kai", isGroup: false, participants: [], lastMessageAt: 1, isSpam: false, hasGroupPhoto: false, updatedAt: 1,
  }));
  await t.run((ctx) => ctx.db.insert("comma_chat_aliases", { chatGuid: "iMessage;-;+14155552671", conversationId, service: "iMessage" }));
  for (const to of [{ address: "(415) 555-2671" }, { address: "+1 415 555 2671" }, { chatGuid: "iMessage;-;+14155552671" }, { conversationId }]) {
    const result = await t.mutation(internal.comma.drafts.prepareDraft, { ...to, text: `hi ${JSON.stringify(to)}` });
    expect(result.conversationId).toBe(conversationId);
  }
  expect(await t.run((ctx) => ctx.db.query("comma_drafts").collect())).toHaveLength(1);
  await expect(t.mutation(internal.comma.drafts.prepareDraft, { address: "+15559999999", text: "x" })).rejects.toThrow("No conversation");
  await expect(t.query(internal.comma.drafts.resolveDraftTarget, { address: "(415) 555-2671" })).resolves.toBe(conversationId);
  await expect(t.query(internal.comma.drafts.resolveDraftTarget, { address: "+15559999999" })).rejects.toThrow("No conversation");
  await expect(t.mutation(internal.comma.drafts.prepareDraft, { address: "+14155552671", conversationId, text: "x" })).rejects.toThrow("exactly one");
  await expect(as.query(api.comma.queries.getDraft, { conversationId })).resolves.toMatchObject({ source: "agent" });
});

test("prepareDraft never overwrites the user's own text unless forced, and replaces an agent draft", async () => {
  const { t, as, conversationId } = await setup();
  await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "mine" });
  await expect(t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "agent" })).rejects.toThrow("user wrote");
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ text: "mine", source: "user" });

  const forced = await t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "agent", note: "Asked about Friday", force: true });
  expect(forced.replaced).toBe(true);
  const { storageId } = await stored(t);
  await t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "agent v2", attachments: [storageId] });
  const draft = await as.query(api.comma.queries.getDraft, { conversationId });
  expect(draft).toMatchObject({ text: "agent v2", source: "agent", attachments: [{ storageId, filename: "photo.png", mimeType: "image/png", size: 9 }] });
  expect(draft?.note).toBeUndefined();
  expect(draft?.attachments?.[0]?.url).toEqual(expect.any(String));
});

test("an agent chat's draft names its chat through the user's edit, and a CLI draft over it names none", async () => {
  const { t, as, conversationId } = await setup();
  const chatId = await t.run((ctx) => ctx.db.insert("comma_agent_chats", {
    conversationId, state: "idle", model: "claude-opus-5-5", effort: "high", createdAt: 1, updatedAt: 1,
  }));
  await t.mutation(internal.comma.agent.agentDraft, { chatId, conversationId, itemKey: "d", text: "On my way" });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ agentChatId: chatId, source: "agent" });
  await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "On my way!" });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ agentChatId: chatId, source: "user" });
  await t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "From the CLI", force: true });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).not.toHaveProperty("agentChatId");
});

test("prepareDraft rejects attachments that skipped storeAttachment", async () => {
  const { t, conversationId } = await setup();
  const raw = await t.run((ctx) => ctx.storage.store(new Blob(["x"])));
  await expect(t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "x", attachments: [raw] })).rejects.toThrow("storeAttachment");
  await expect(t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: " " })).rejects.toThrow("text or an attachment");
});

test("prepareDraft rejects attachments when the conversation platform does not support them", async () => {
  const { t, conversationId } = await setup();
  const { storageId } = await stored(t);
  const original = PROFILES.imessage.features.attachments;
  PROFILES.imessage.features.attachments = { ...original, services: [] };
  try {
    await expect(t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "x", attachments: [storageId] }))
      .rejects.toThrow("iMessage can't send attachments");
    expect(await t.run((ctx) => ctx.db.query("comma_drafts").collect())).toEqual([]);
  } finally {
    PROFILES.imessage.features.attachments = original;
  }
});

test("editing an agent draft makes it the user's and keeps its attachments; an echo is not an edit", async () => {
  const { t, as, conversationId } = await setup();
  const { storageId } = await stored(t);
  await t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "agent", attachments: [storageId] });
  await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "agent" });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ source: "agent" });
  await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "edited" });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ source: "user", text: "edited", attachments: [{ storageId }] });
  // Emptying the text keeps a draft that still has attachments; removing the last one deletes it.
  await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "" });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ text: "", attachments: [{ storageId }] });
  await as.mutation(api.comma.drafts.removeDraftAttachment, { conversationId, storageId });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toBeNull();
});

test("sending a drafted attachment clears the draft, another attachment does not", async () => {
  const { t, as, conversationId } = await setup();
  const { storageId } = await stored(t);
  const other = await stored(t, "other.png");
  await t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "caption", attachments: [storageId] });
  const send = (id: typeof storageId, clientKey: string) => as.mutation(api.comma.outbox.enqueue, {
    clientKey, conversationId, payload: { kind: "sendAttachment", storageId: id, filename: "photo.png", mimeType: "image/png", isAudioMessage: false },
  });
  await send(other.storageId, "a");
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).not.toBeNull();
  await send(storageId, "b");
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toBeNull();
});

test("listDrafts lists every draft newest first and the agent list and delete touch only agent drafts", async () => {
  const { t, as, conversationId } = await setup();
  const second = await t.run((ctx) => ctx.db.insert("comma_conversations", {
    platform: "imessage", conversationKey: "dm:sam@example.com", primaryChatGuid: "iMessage;-;sam@example.com", chatGuids: ["iMessage;-;sam@example.com"],
    displayName: "Sam", isGroup: false, participants: [], lastMessageAt: 1, isSpam: false, hasGroupPhoto: false, updatedAt: 1,
  }));
  await t.run((ctx) => ctx.db.insert("comma_chat_aliases", { chatGuid: "iMessage;-;sam@example.com", conversationId: second, service: "iMessage" }));
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  await t.run((ctx) => ctx.db.insert("comma_drafts", { conversationId, text: "legacy", updatedAt: 500 }));
  const { storageId } = await stored(t);
  clock.mockReturnValue(2000);
  await t.mutation(internal.comma.drafts.prepareDraft, { address: "Sam@Example.com", text: "agent", note: "Line one\nLine two", attachments: [storageId] });
  expect(await as.query(api.comma.queries.listDrafts, {})).toEqual([
    { conversationId: second, text: "agent", updatedAt: 2000, source: "agent", note: "Line one\nLine two", attachmentCount: 1 },
    { conversationId, text: "legacy", updatedAt: 500, source: "user", attachmentCount: 0 },
  ]);
  expect((await t.query(internal.comma.drafts.listAgentDrafts, {})).map((d) => d.conversationId)).toEqual([second]);
  expect(await t.mutation(internal.comma.drafts.deleteAgentDraft, { conversationId })).toBe(false);
  expect(await t.mutation(internal.comma.drafts.deleteAgentDraft, { conversationId: second })).toBe(true);
  expect(await t.run((ctx) => ctx.storage.get(storageId))).toBeNull();
  expect((await as.query(api.comma.queries.listDrafts, {})).map((d) => d.conversationId)).toEqual([conversationId]);
  await expect(t.query(api.comma.queries.listDrafts, {})).rejects.toThrow("Unauthorized");
});

test("draftOwner identifies agent chats and bot item-ID prefixes", () => {
  const chatId = "chat_123" as Id<"comma_agent_chats">;
  expect(draftOwner(undefined, chatId)).toBe(`agent:${chatId}`);
  expect(draftOwner("Pluto PLUTO-12", chatId)).toBe(`agent:${chatId}`);
  expect(draftOwner("SAV-1")).toBe("bot:SAV");
  expect(draftOwner("Pluto PLUTO-12")).toBe("bot:PLUTO");
  expect(draftOwner("AE-28 follow up")).toBe("bot:AE");
  expect(draftOwner("WV-29")).toBe("bot:WV");
  expect(draftOwner("TEAM-23")).toBe("bot:TEAM");
  expect(draftOwner("REC-22")).toBe("bot:REC");
  expect(draftOwner("UW27-21")).toBe("bot:UW27");
  expect(draftOwner("Asked about Friday")).toBeNull();
  expect(draftOwner("2026-12-22 reminder")).toBeNull();
  expect(draftOwner(undefined)).toBeNull();
});

test("prepareDraft guards bot-owned drafts against cross-bot and unlabelled overwrites unless forced", async () => {
  const { t, as, conversationId } = await setup();

  // Bot A places a draft; Bot B cannot overwrite it without force.
  await t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "Pluto draft", note: "Pluto PLUTO-12" });
  await expect(
    t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "Sav draft", note: "SAV-1" }),
  ).rejects.toThrow("pending agent draft (Pluto PLUTO-12)");
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({
    text: "Pluto draft", note: "Pluto PLUTO-12", source: "agent",
  });

  // Same bot can update its own draft with the same or another item ID.
  const sameItem = await t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "Pluto v2", note: "Pluto PLUTO-12" });
  expect(sameItem.replaced).toBe(true);
  await t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "Pluto v3", note: "PLUTO-14" });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ text: "Pluto v3", note: "PLUTO-14" });

  // Unlabelled or freeform draft cannot overwrite a bot-owned draft without force.
  await expect(
    t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "Unlabelled" }),
  ).rejects.toThrow("pending agent draft (PLUTO-14)");
  await expect(
    t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "Freeform", note: "Quick follow up" }),
  ).rejects.toThrow("pending agent draft (PLUTO-14)");

  // Force replaces another bot's draft.
  const forced = await t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "WV draft", note: "WV-29", force: true });
  expect(forced.replaced).toBe(true);
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ text: "WV draft", note: "WV-29" });

  // Attachment-only bot draft is also protected.
  const { storageId } = await stored(t);
  await t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "", note: "WV-50", attachments: [storageId] });
  await expect(
    t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "AE draft", note: "AE-28" }),
  ).rejects.toThrow("pending agent draft (WV-50)");
  await expect(
    t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "TEAM draft", note: "TEAM-23" }),
  ).rejects.toThrow("pending agent draft (WV-50)");
});

test("agent chat drafts reject other chats and CLI drafts without force, while the same chat updates in place", async () => {
  const { t, as, conversationId } = await setup();
  const chatA = await t.run((ctx) => ctx.db.insert("comma_agent_chats", {
    conversationId, state: "idle", model: "claude-opus-5-5", effort: "high", createdAt: 1, updatedAt: 1,
  }));
  const chatB = await t.run((ctx) => ctx.db.insert("comma_agent_chats", {
    conversationId, state: "idle", model: "claude-opus-5-5", effort: "high", createdAt: 2, updatedAt: 2,
  }));

  expect(await t.mutation(internal.comma.agent.agentDraft, { chatId: chatA, conversationId, itemKey: "a1", text: "From chat A" }))
    .toEqual({ placed: "composer" });

  // Same agent chat can update its own composer draft.
  expect(await t.mutation(internal.comma.agent.agentDraft, { chatId: chatA, conversationId, itemKey: "a2", text: "From chat A v2" }))
    .toEqual({ placed: "composer" });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ text: "From chat A v2", agentChatId: chatA });

  // Another agent chat waits in the pane and leaves chat A's draft intact.
  expect(await t.mutation(internal.comma.agent.agentDraft, { chatId: chatB, conversationId, itemKey: "b1", text: "From chat B" }))
    .toEqual({ placed: "pane" });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ text: "From chat A v2", agentChatId: chatA });

  // External CLI bot cannot overwrite chat A's draft without force.
  await expect(
    t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "From SAV", note: "SAV-1" }),
  ).rejects.toThrow("pending agent draft.");
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ text: "From chat A v2", agentChatId: chatA });

  // With force, CLI replaces it.
  await t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "From SAV", note: "SAV-1", force: true });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ text: "From SAV", note: "SAV-1" });
});

test("attachment-only user draft is still protected from agent overwrite unless forced", async () => {
  const { t, as, conversationId } = await setup();
  const { storageId } = await stored(t);
  await t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "agent", attachments: [storageId] });
  await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "edited" });
  await as.mutation(api.comma.drafts.setDraft, { conversationId, text: "" });
  await expect(
    t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "agent replacement" }),
  ).rejects.toThrow("user wrote");
  await t.mutation(internal.comma.drafts.prepareDraft, { conversationId, text: "agent replacement", force: true });
  expect(await as.query(api.comma.queries.getDraft, { conversationId })).toMatchObject({ text: "agent replacement", source: "agent" });
});
