import { UnknownSendError } from "../../commands";
import { deleteMirroredChat } from "./messaging-ingest";
import { accept, ownedByConvex, requireChat, type HandlerMap } from "./types";

export const messagingHandlers = {
  send: { execute: async (ctx, payload) => {
    const sent = await ctx.commands.send(requireChat(ctx), payload, ctx.row.clientKey);
    if (!sent.ok) throw sent.unknown ? new UnknownSendError(sent.error) : new Error(sent.error);
    return { kind: "send", message: sent.value };
  } },
  react: { execute: async (ctx, payload) => {
    const chatGuid = requireChat(ctx);
    accept(await ctx.commands.react(payload.messageGuid, { ...payload, chatGuid, siblings: ctx.writer.siblingGuids(chatGuid) }));
    return { kind: "react", ok: true };
  } },
  edit: { execute: async (ctx, payload) => {
    accept(await ctx.commands.edit(payload.messageGuid, payload.text, payload.partIndex));
    return { kind: "edit", ok: true };
  } },
  unsend: { execute: async (ctx, payload) => {
    accept(await ctx.commands.unsend(payload.messageGuid, payload.partIndex));
    return { kind: "unsend", ok: true };
  } },
  delete: { execute: async (ctx, payload) => {
    accept(await ctx.commands.delete(payload.messageGuid, ctx.writer.siblingGuids(requireChat(ctx))));
    return { kind: "delete", ok: true };
  } },
  // Convex has already read the conversation; this only sends iMessage's read receipt.
  // Skip if a newer inbound message arrived after this read was queued so Messages does not mark it read unseen.
  markRead: { execute: async (ctx) => {
    const siblings = ctx.writer.siblingGuids(requireChat(ctx));
    const queuedAt = ctx.row.createdAt;
    if (!Number.isFinite(queuedAt) || !ctx.writer.hasInboundAfter(siblings, queuedAt)) {
      accept({ ok: await ctx.commands.markRead(siblings), error: "BlueBubbles mark read failed" });
    }
    return { kind: "markRead", ok: true };
  } },
  markUnread: ownedByConvex(), pin: ownedByConvex(), mute: ownedByConvex(), settle: ownedByConvex(), unsettle: ownedByConvex(),
  rename: { execute: async (ctx, payload) => {
    accept(await ctx.commands.rename(requireChat(ctx), payload.name));
    return { kind: "rename", ok: true };
  } },
  createChat: { longRunning: true, execute: async (ctx, payload) => {
    if (ctx.chatGuid) throw new Error("createChat must be global");
    const result = await ctx.commands.createChat(payload);
    if (!result.ok) throw result.unknown ? new UnknownSendError(result.error) : new Error(result.error);
    const { chat, message } = result.value;
    await mirrorAfterEffect(() => ctx.writer.exclusive(async () => {
      await ctx.writer.ensureChat(chat.guid);
      await ctx.writer.postMessages([{ ...chat.lastMessage!, chats: [{ guid: chat.guid }] }]);
    }));
    const conversationId = ctx.writer.conversationIds.get(chat.guid);
    return { kind: "createChat", ...(conversationId ? { conversationId } : {}), chatGuid: chat.guid, service: message.service, isGroup: payload.addresses.length > 1,
      participants: (chat.participants ?? []).map((p) => p.address), message };
  } },
  sendContact: { longRunning: true, execute: async (ctx, payload) => {
    const result = await ctx.commands.sendContact(requireChat(ctx), payload);
    if (!result.ok) throw result.unknown ? new UnknownSendError(result.error) : new Error(result.error);
    return { kind: "sendContact", message: result.value };
  } },
  participant: { longRunning: true, execute: async (ctx, payload) => {
    accept(await ctx.commands.participant(requireChat(ctx), payload.address, payload.action));
    await mirrorAfterEffect(() => ctx.writer.exclusive(() => ctx.writer.refreshChats()));
    return { kind: "participant", ok: true };
  } },
  leaveGroup: { longRunning: true, execute: async (ctx) => {
    accept(await ctx.commands.leaveGroup(requireChat(ctx)));
    await mirrorAfterEffect(() => ctx.writer.exclusive(() => ctx.writer.refreshChats()));
    return { kind: "leaveGroup", ok: true };
  } },
  deleteChat: { longRunning: true, execute: async (ctx, payload) => {
    if (!ctx.writer.siblingGuids(requireChat(ctx)).includes(payload.chatGuid)) {
      throw new Error("Chat alias is not in this conversation");
    }
    const deleted = await ctx.commands.deleteChat(payload.chatGuid);
    // An interrupted delete leaves the chat gone in BlueBubbles while still mirrored in Convex; allow finishing the mirror cleanup.
    if (!deleted.ok && !deleted.error.includes("Failed to delete chat! Chat not found")) accept(deleted);
    await mirrorAfterEffect(() => ctx.writer.exclusive(async () => {
      ctx.writer.deps.db.deleteSuggestionLearningFor([ctx.row.conversationId!, payload.chatGuid]);
      await deleteMirroredChat(ctx.writer.deps.ingest, payload.chatGuid, ctx.signal);
      ctx.writer.conversationIds.delete(payload.chatGuid);
      await ctx.writer.refreshChats();
    }));
    return { kind: "deleteChat", ok: true };
  } },
  createFaceTimeLink: { longRunning: true, execute: async (ctx) => {
    const result = await ctx.commands.createFaceTimeLink(requireChat(ctx));
    if (!result.ok) throw result.unknown ? new UnknownSendError(result.error) : new Error(result.error);
    return { kind: "createFaceTimeLink", message: result.value };
  } },
} satisfies Partial<HandlerMap>;

async function mirrorAfterEffect(work: () => Promise<void>): Promise<void> {
  try { await work(); }
  catch (error) { throw new UnknownSendError(`Operation completed but mirror outcome is unknown: ${String(error)}`); }
}
