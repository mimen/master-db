import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

import { ingestAccount } from "./accounts";
import { imessage } from "./conversationIdentity";
import { findMessage } from "./conversationLookup";
import { MODEL_TEXT_UNSET } from "./messageShape";
import { refreshLastMessage } from "./pendingSends";
import { messageKey } from "./reactions";
import { applyReaction } from "./reactionStore";

/** What a confirmed iMessage command changes in Convex that no BlueBubbles event will report. */
export async function applyIMessageResult(ctx: MutationCtx, row: Doc<"comma_outbox">): Promise<void> {
  const { payload, conversationId, route } = row;
  if (!conversationId) return;
  const account = await ingestAccount(ctx, { platform: imessage.platform, accountId: route?.platform === "imessage" ? route.accountId : undefined });
  if (payload.kind === "delete") {
    const scope = { platform: imessage.platform, accountId: account._id };
    const message = await findMessage(ctx, scope, payload.messageGuid);
    if (!message || message.conversationId !== conversationId) return;
    if (!message.retracted) {
      const now = Date.now();
      await ctx.db.patch(message._id, { ...MODEL_TEXT_UNSET, retracted: true, text: "", mentions: [], dateRetracted: now, sourceVersion: Math.max(message.sourceVersion + 1, now) });
    }
    await refreshLastMessage(ctx, conversationId);
    const preview = (await ctx.db.get(conversationId))?.lastMessage;
    if (preview && preview.guid === payload.messageGuid) await ctx.db.patch(conversationId, { lastMessage: undefined });
    return;
  }
  if (payload.kind !== "react" || !payload.remove) return;
  const targetKey = messageKey(imessage.platform, account._id, payload.messageGuid);
  // A quick react-then-remove can be dated before the Mac stamped the add; advance past any stored reaction from me.
  const existing = await ctx.db.query("comma_reactions").withIndex("by_targetKey", (q) => q.eq("targetKey", targetKey)).collect();
  const latestMine = existing.filter((item) => item.isFromMe).reduce((max, item) => Math.max(max, item.at), 0);
  // macOS 15 removes a tapback by deleting its chat.db row, so no removal row ever reaches the bridge.
  await applyReaction(ctx, {
    platform: imessage.platform,
    conversationId,
    targetKey,
    key: payload.reaction,
    isFromMe: true,
    at: Math.max(row.createdAt, latestMine + 1),
    removed: true,
  });
}
