import type { BBScheduledMessage } from "../../bb-types";
import { UnknownSendError } from "../../commands";
import { mapScheduledMessage } from "../../scheduled";
import { scheduledAlreadySent, ScheduledSendNow } from "../../scheduled-send-now";
import { publishScheduled } from "../scheduled-mirror";
import { accept, requireChat, type IMessageContext, type HandlerMap } from "./types";

async function scheduledTarget(ctx: IMessageContext, id: number): Promise<BBScheduledMessage> {
  if (!Number.isInteger(id) || id <= 0) throw new Error("invalid schedule id");
  const listed = await ctx.commands.bb.listScheduledMessages();
  if (!listed.ok) throw new Error(listed.error);
  const scheduled = listed.value.find((item) => Number(item.id) === id);
  if (!scheduled) throw new Error("scheduled message not found");
  if (!ctx.writer.siblingGuids(requireChat(ctx)).includes(scheduled.payload.chatGuid)) {
    throw new Error("scheduled message is not in this conversation");
  }
  return scheduled;
}

async function publishAfterEffect(ctx: IMessageContext, label: string): Promise<void> {
  try {
    await publishScheduled(ctx.commands.bb, ctx.writer.deps.ingest);
  } catch (error) {
    throw new UnknownSendError(`${label}, but mirror failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function scheduledResult(ctx: IMessageContext, raw: BBScheduledMessage) {
  await publishAfterEffect(ctx, "Scheduled message saved");
  return mapScheduledMessage(raw, ctx.writer.conversation(raw.payload.chatGuid, ctx.commands.names)?.displayName ?? raw.payload.chatGuid);
}

export const scheduledHandlers = {
  schedule: { execute: async (ctx, payload) => {
    const result = await ctx.commands.schedule({ ...payload, chatGuid: requireChat(ctx) });
    if (!result.ok) throw result.unknown ? new UnknownSendError(result.error) : new Error(result.error);
    return { kind: "schedule", scheduled: await scheduledResult(ctx, result.value) };
  } },
  editScheduled: { execute: async (ctx, payload) => {
    const target = await scheduledTarget(ctx, payload.bbId);
    if (scheduledAlreadySent(target)) throw new Error("scheduled message was already sent");
    const result = await ctx.commands.schedule({ ...payload, chatGuid: target.payload.chatGuid }, payload.bbId);
    if (!result.ok) throw result.unknown ? new UnknownSendError(result.error) : new Error(result.error);
    return { kind: "editScheduled", scheduled: await scheduledResult(ctx, result.value) };
  } },
  cancelScheduled: { execute: async (ctx, payload) => {
    const target = await scheduledTarget(ctx, payload.bbId);
    if (scheduledAlreadySent(target)) throw new Error("scheduled message was already sent");
    accept(await ctx.commands.cancelScheduled(payload.bbId));
    await publishAfterEffect(ctx, "Scheduled message cancelled");
    return { kind: "cancelScheduled", ok: true };
  } },
  sendScheduledNow: { execute: async (ctx, payload) => {
    await scheduledTarget(ctx, payload.bbId);
    accept(await new ScheduledSendNow(ctx.commands.bb).send(payload.bbId));
    await publishAfterEffect(ctx, "Scheduled message sent now");
    return { kind: "sendScheduledNow", ok: true };
  } },
} satisfies Partial<HandlerMap>;
