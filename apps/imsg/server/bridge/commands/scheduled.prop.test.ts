import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import type { BBScheduledMessageStatus } from "../../bb-types";
import { FakeBlueBubbles } from "../../bluebubbles-fake";
import { ChatCommands } from "../../commands";
import { ContactBook } from "../../contacts";
import { OverlayDb } from "../../db";
import { ScheduledSendNow } from "../../scheduled-send-now";
import { FakeIngest } from "../fake-ingest";
import { MessageWriter } from "../live";
import type { OutboxRow } from "../outbox";
import { messagingHandlers } from "./messaging";
import { scheduledHandlers } from "./scheduled";
import type { IMessageContext } from "./types";

const CHAT = "iMessage;-;+15550001111";
const SIBLING = "SMS;-;+15550001111";

function makeCtx(status: BBScheduledMessageStatus, bbId: number, sendAt: number) {
  const bb = new FakeBlueBubbles({
    chats: [CHAT, SIBLING].map((guid) => ({
      guid,
      participants: [{ address: "+15550001111" }],
      messages: [{ guid: `${guid}-m`, originalROWID: 1, text: "hi", dateCreated: 1 }],
    })),
    scheduledMessages: [{
      id: bbId,
      type: "send-message",
      payload: { chatGuid: SIBLING, message: "queued", method: "private-api" },
      scheduledFor: sendAt,
      schedule: { type: "once" },
      status,
      error: null,
      sentAt: null,
    }],
  });
  const db = new OverlayDb(":memory:");
  const commands = new ChatCommands(bb, new ContactBook(bb));
  const ingest = new FakeIngest();
  const writer = new MessageWriter({ bb, db, ingest });
  writer.conversationIds.set(CHAT, ingest.id);
  writer.conversationIds.set(SIBLING, ingest.id);
  const ctx: IMessageContext = {
    chatGuid: CHAT,
    commands,
    writer,
    row: {} as OutboxRow,
    signal: new AbortController().signal,
    withLeaseRenewal: (work) => work(),
  };
  return { bb, ingest, ctx };
}

describe("Scheduled and messaging handler property tests", () => {
  // Bug history: 8e7faaa6 (#119) — Send now and Edit refuse any scheduled iMessage that already went out or is in-progress.
  test("[8e7faaa6-scheduled] editScheduled and sendScheduledNow always refuse complete or in-progress rows with zero mutations", async () => {
    const future = Date.now() + 86_400_000;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("complete", "in-progress"),
        fc.integer({ min: 1, max: 1000 }),
        fc.string({ minLength: 1, maxLength: 30 }).filter((s) => s.length > 0 && s.trim() === s),
        async (status, bbId, nextText) => {
          const { bb, ingest, ctx } = makeCtx(status, bbId, future);
          await expect(
            scheduledHandlers.editScheduled.execute(ctx, { kind: "editScheduled", bbId, text: nextText, sendAt: future + 60_000 }),
          ).rejects.toThrow("already sent");
          await expect(
            scheduledHandlers.sendScheduledNow.execute(ctx, { kind: "sendScheduledNow", bbId }),
          ).rejects.toThrow("already sent");
          expect(await new ScheduledSendNow(bb).send(bbId)).toEqual({ ok: false, error: "scheduled message was already sent" });
          expect(bb.scheduledUpdates).toEqual([]);
          expect(bb.sentTexts).toEqual([]);
          expect(ingest.calls).toEqual([]);
        },
      ),
      { numRuns: 40 },
    );
  });

  test("pending/error scheduled edits preserve the row's original sibling chatGuid; invalid ids and Convex-owned triage commands always fail", async () => {
    const future = Date.now() + 86_400_000;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("pending", "error"),
        fc.integer({ min: 1, max: 500 }),
        fc.string({ minLength: 1, maxLength: 25 }).filter((s) => s.length > 0 && s.trim() === s),
        fc.oneof(fc.integer({ min: -100, max: 0 }), fc.double({ min: 0.1, max: 10.9, noNaN: true }).filter((n) => !Number.isInteger(n))),
        async (status, bbId, nextText, badId) => {
          const { bb, ctx } = makeCtx(status, bbId, future);
          const edited = await scheduledHandlers.editScheduled.execute(ctx, {
            kind: "editScheduled",
            bbId,
            text: nextText,
            sendAt: future + 5000,
          });
          expect(edited.scheduled.chatGuid).toBe(SIBLING);
          expect(edited.scheduled.text).toBe(nextText);
          expect(bb.scheduledUpdates).toHaveLength(1);
          expect(bb.scheduledUpdates[0]!.chatGuid).toBe(SIBLING);

          await expect(
            scheduledHandlers.cancelScheduled.execute(ctx, { kind: "cancelScheduled", bbId: badId }),
          ).rejects.toThrow("invalid schedule id");
        },
      ),
      { numRuns: 30 },
    );

    // Every Convex-owned triage command on the Mini rejects without touching BlueBubbles.
    const { bb, ctx } = makeCtx("pending", 1, future);
    for (const payload of [
      { kind: "markUnread" } as const,
      { kind: "pin", value: true } as const,
      { kind: "mute", value: true } as const,
      { kind: "settle", messageGuid: "m1" } as const,
      { kind: "unsettle" } as const,
    ]) {
      const handler = messagingHandlers[payload.kind] as { execute: (c: IMessageContext, p: typeof payload) => Promise<unknown> };
      await expect(handler.execute(ctx, payload)).rejects.toThrow("Convex applies this command");
    }
    expect(bb.sentTexts).toEqual([]);
  });
});
