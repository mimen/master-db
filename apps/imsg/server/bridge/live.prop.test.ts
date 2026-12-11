import { afterEach, describe, expect, spyOn, test } from "bun:test";
import fc from "fast-check";
import type { BBChat, BBMessage } from "../bb-types";
import { FakeBlueBubbles } from "../bluebubbles-fake";
import { OverlayDb } from "../db";
import { FakeIngest } from "./fake-ingest";
import { batches, LiveBridge, MessageWriter, RESCAN_MS } from "./live";
import { sourceVersion, toConversationInputs } from "./mapper";

const CHAT = "iMessage;-;+15550001111";
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

describe("LiveBridge, MessageWriter, and mapper property tests", () => {
  // Bug history: 8e7faaa6 (#119) — unreadable live message is dropped after 6 reads without stalling messages behind it.
  test("[8e7faaa6-live] unreadable live messages never stall readable messages behind them and drop after 6 reads, while transient failures recover", async () => {
    const errSpy = spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    stops.push(() => { errSpy.mockRestore(); warnSpy.mockRestore(); });

    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            kind: fc.constantFrom<"readable" | "ghost-empty" | "ghost-throw" | "transient">("readable", "ghost-empty", "ghost-throw", "transient"),
            recoverOnRead: fc.integer({ min: 2, max: 5 }),
          }),
          { minLength: 1, maxLength: 10 },
        ),
        async (specs) => {
          const readableMessages: BBMessage[] = [];
          const transientMap = new Map<string, { recoverOnRead: number; msg: BBMessage }>();
          const throwGuids = new Set<string>();
          const allEmitted: { guid: string; kind: string }[] = [];

          specs.forEach((spec, idx) => {
            const guid = `msg-${idx}`;
            const msg: BBMessage = {
              guid,
              originalROWID: idx + 1,
              text: `body-${idx}`,
              dateCreated: 10_000 + idx,
              chats: [{ guid: CHAT }],
            };
            allEmitted.push({ guid, kind: spec.kind });
            if (spec.kind === "readable") readableMessages.push(msg);
            else if (spec.kind === "transient") transientMap.set(guid, { recoverOnRead: spec.recoverOnRead, msg });
            else if (spec.kind === "ghost-throw") throwGuids.add(guid);
          });

          const bb = new FakeBlueBubbles({
            chats: [{ guid: CHAT, participants: [{ address: "+15550001111" }], messages: readableMessages }],
          });
          const readCounts = new Map<string, number>();
          const origRead = bb.messageWithReactions.bind(bb);
          spyOn(bb, "messageWithReactions").mockImplementation(async (guid) => {
            const count = (readCounts.get(guid) ?? 0) + 1;
            readCounts.set(guid, count);
            if (throwGuids.has(guid)) return { ok: false, error: "bb read error" };
            const transient = transientMap.get(guid);
            if (transient) {
              return count >= transient.recoverOnRead
                ? { ok: true, value: [transient.msg] }
                : { ok: true, value: [] };
            }
            return origRead(guid);
          });

          const ingest = new FakeIngest();
          const writer = new MessageWriter({ bb, db: new OverlayDb(":memory:"), ingest });
          const live = new LiveBridge(writer);
          try {
            await live.flush();
            ingest.calls.length = 0;

            for (const item of allEmitted) {
              bb.emit({ kind: "new-message", message: { guid: item.guid, chats: [{ guid: CHAT }] } });
            }

            // First flush MUST deliver every initially readable message regardless of unreadable rows ahead of it.
            await live.flush();
            const deliveredAfterFirst = new Set(
              ingest.calls.filter((c) => c.kind === "messages").flatMap((c) => c.body.messages.map((m) => m.guid)),
            );
            for (const item of allEmitted) {
              if (item.kind === "readable") expect(deliveredAfterFirst.has(item.guid)).toBe(true);
            }

            // Within 6 reads total, every transient message recovers and every permanently unreadable ghost is dropped.
            for (let pass = 1; pass < 8 && live.pending > 0; pass++) {
              await live.flush();
            }
            expect(live.pending).toBe(0);

            const deliveredAll = new Set(
              ingest.calls.filter((c) => c.kind === "messages").flatMap((c) => c.body.messages.map((m) => m.guid)),
            );
            for (const item of allEmitted) {
              if (item.kind === "readable" || item.kind === "transient") {
                expect(deliveredAll.has(item.guid)).toBe(true);
              } else {
                expect(deliveredAll.has(item.guid)).toBe(false);
                expect(readCounts.get(item.guid)).toBe(6);
              }
            }
          } finally {
            live.stop();
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  test("sourceVersion is strictly monotonic in (ROWID, editSequence) and batches partitions cleanly with chunk size <= 200", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 0, max: 999 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 0, max: 999 }),
        (r1, s1, r2, s2) => {
          const v1 = sourceVersion({ guid: "a", originalROWID: r1 }, s1);
          const v2 = sourceVersion({ guid: "b", originalROWID: r2 }, s2);
          const cmp = r1 !== r2 ? Math.sign(r1 - r2) : Math.sign(s1 - s2);
          expect(Math.sign(v1 - v2)).toBe(cmp);
        },
      ),
      { numRuns: 100 },
    );

    fc.assert(
      fc.property(fc.array(fc.integer(), { minLength: 0, maxLength: 450 }), (rows) => {
        const parts = batches(rows);
        expect(parts.flat()).toEqual(rows);
        for (const p of parts) {
          expect(p.length).toBeGreaterThanOrEqual(1);
          expect(p.length).toBeLessThanOrEqual(200);
        }
      }),
      { numRuns: 60 },
    );
  });

  test("toConversationInputs grouping and primary chat selection are order-independent (commutative under permutations)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            service: fc.constantFrom("iMessage", "SMS"),
            phone: fc.constantFrom("+15550001111", "+15550002222", "+15550003333"),
            lastAt: fc.integer({ min: 1, max: 100_000 }),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        (specs) => {
          const unique = new Map<string, BBChat>();
          for (const s of specs) {
            const guid = `${s.service};-;${s.phone}`;
            if (!unique.has(guid)) {
              unique.set(guid, {
                guid,
                participants: [{ address: s.phone }],
                lastMessage: { guid: `m-${guid}`, originalROWID: 1, text: "hi", dateCreated: s.lastAt },
              });
            }
          }
          const forward = toConversationInputs([...unique.values()])
            .sort((a, b) => a.conversationKey.localeCompare(b.conversationKey));
          const reversed = toConversationInputs([...unique.values()].reverse())
            .sort((a, b) => a.conversationKey.localeCompare(b.conversationKey));
          expect(reversed).toEqual(forward);
        },
      ),
      { numRuns: 60 },
    );
  });

  test("MessageWriter dedupes unchanged rows within 24h and re-posts after RESCAN_MS elapses", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 1, max: 100 }), { minLength: 1, maxLength: 10 }),
        fc.integer({ min: 1, max: RESCAN_MS - 1 }),
        async (rawIds, withinDelta) => {
          const ids = [...new Set(rawIds)];
          let now = 2_000_000_000_000;
          const msgs: BBMessage[] = ids.map((id) => ({
            guid: `g-${id}`,
            originalROWID: id,
            text: `t-${id}`,
            dateCreated: now - 1000,
            chats: [{ guid: CHAT }],
          }));
          const bb = new FakeBlueBubbles({
            chats: [{ guid: CHAT, participants: [{ address: "+15550001111" }], messages: msgs }],
          });
          const ingest = new FakeIngest();
          const writer = new MessageWriter({ bb, db: new OverlayDb(":memory:"), ingest, now: () => now });
          await writer.refreshChats();

          const first = await writer.postMessages(msgs);
          expect(first).toHaveLength(ids.length);

          // Re-posting within < RESCAN_MS posts 0 messages.
          now += withinDelta;
          const second = await writer.postMessages(msgs);
          expect(second).toHaveLength(0);

          // Advancing past RESCAN_MS resets cache and re-posts every message.
          now += RESCAN_MS;
          const third = await writer.postMessages(msgs);
          expect(third).toHaveLength(ids.length);
        },
      ),
      { numRuns: 25 },
    );
  });
});
