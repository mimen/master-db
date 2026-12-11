import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import fc from "fast-check";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BBMessage } from "../bb-types";
import { FakeBlueBubbles } from "../bluebubbles-fake";
import { OverlayDb } from "../db";
import { FakeIngest } from "./fake-ingest";
import { MessageWriter, RESCAN_MS } from "./live";
import { ReconcileBridge } from "./reconcile";

const CHAT = "iMessage;-;+15550001111";
const NOW = 2_000_000_000_000;
const BASE_CONFIG = { dbPath: "/nonexistent/overlay", bbUrl: "http://bb", convexSiteUrl: "http://convex" };

const dirs: string[] = [];
const stops: (() => void)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function makeFixture(messages: BBMessage[]) {
  const bb = new FakeBlueBubbles({
    chats: [{ guid: CHAT, participants: [{ address: "+15550001111" }], messages }],
  });
  const db = new OverlayDb(":memory:");
  const ingest = new FakeIngest();
  const writer = new MessageWriter({ bb, db, ingest, now: () => NOW });
  return { bb, db, ingest, writer };
}

describe("ReconcileBridge property invariants", () => {
  test("backfill checkpoint validation accepts valid cursor >= 0 and rejects every malformed or mismatched checkpoint", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    stops.push(() => warn.mockRestore());
    const dir = await mkdtemp(join(tmpdir(), "comma-reconcile-ckpt-"));
    dirs.push(dir);
    const dbPath = join(dir, "overlay");
    const ckptPath = `${dbPath}.comma-backfill.json`;

    // Valid checkpoints: cursor === 0 and arbitrary positive safe integers with matching target.
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 1_000_000 })),
        async (cursor) => {
          await Bun.write(ckptPath, JSON.stringify({
            cursor,
            siteUrl: BASE_CONFIG.convexSiteUrl,
            bbUrl: BASE_CONFIG.bbUrl,
          }));
          const { writer } = makeFixture([]);
          const rec = new ReconcileBridge(writer, { ...BASE_CONFIG, dbPath }, { chatDbPath: "/nonexistent/chat.db", now: () => NOW });
          try {
            expect(rec.cursor).toBe(cursor);
          } finally {
            rec.stop();
          }
        },
      ),
      { numRuns: 20 },
    );

    // Invalid checkpoints: every single malformed/mismatched condition must throw.
    const invalidCheckpoints: unknown[] = [
      null,
      42,
      "string",
      { siteUrl: BASE_CONFIG.convexSiteUrl, bbUrl: BASE_CONFIG.bbUrl },
      { cursor: "5", siteUrl: BASE_CONFIG.convexSiteUrl, bbUrl: BASE_CONFIG.bbUrl },
      { cursor: 1.5, siteUrl: BASE_CONFIG.convexSiteUrl, bbUrl: BASE_CONFIG.bbUrl },
      { cursor: -1, siteUrl: BASE_CONFIG.convexSiteUrl, bbUrl: BASE_CONFIG.bbUrl },
      { cursor: Number.MAX_SAFE_INTEGER + 2, siteUrl: BASE_CONFIG.convexSiteUrl, bbUrl: BASE_CONFIG.bbUrl },
      { cursor: 5, bbUrl: BASE_CONFIG.bbUrl },
      { cursor: 5, siteUrl: "http://other", bbUrl: BASE_CONFIG.bbUrl },
      { cursor: 5, siteUrl: BASE_CONFIG.convexSiteUrl },
      { cursor: 5, siteUrl: BASE_CONFIG.convexSiteUrl, bbUrl: "http://other" },
    ];
    for (const payload of invalidCheckpoints) {
      await Bun.write(ckptPath, JSON.stringify(payload));
      const { writer } = makeFixture([]);
      expect(() => new ReconcileBridge(writer, { ...BASE_CONFIG, dbPath }, { chatDbPath: "/nonexistent/chat.db", now: () => NOW }))
        .toThrow("Invalid or wrong-target backfill checkpoint");
    }
  });

  test("cursor is strictly monotonic: source ROWID reset refuses to move backwards, empty source stays 0, and valid growth advances to exact max ROWID", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    stops.push(() => { log.mockRestore(); warn.mockRestore(); });

    // Empty source with cursor === 0 succeeds cleanly without crashing on absent latest row.
    {
      const { writer } = makeFixture([]);
      const rec = new ReconcileBridge(writer, BASE_CONFIG, { chatDbPath: "/nonexistent/chat.db", now: () => NOW });
      try {
        await rec.flush();
        expect(rec.cursor).toBe(0);
        expect(rec.pending).toBe(0);
        expect(rec.lastReconcileAt).toBe(NOW);
      } finally {
        rec.stop();
      }
    }

    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 1, max: 3500 }), { minLength: 0, maxLength: 15 }),
        fc.integer({ min: 0, max: 4000 }),
        async (rawRowids, startCursor) => {
          const rowids = [...new Set(rawRowids)].sort((a, b) => a - b);
          const messages: BBMessage[] = rowids.map((id) => ({
            guid: `m-${id}`,
            originalROWID: id,
            text: `msg-${id}`,
            dateCreated: NOW - 10_000,
            chats: [{ guid: CHAT }],
          }));
          const { writer, db, ingest } = makeFixture(messages);
          const target = `${BASE_CONFIG.convexSiteUrl}|${BASE_CONFIG.bbUrl}`;
          if (startCursor > 0) db.setBridgeCursor(target, startCursor);
          const rec = new ReconcileBridge(writer, BASE_CONFIG, { chatDbPath: "/nonexistent/chat.db", now: () => NOW });
          try {
            const maxRowid = rowids.length ? rowids[rowids.length - 1]! : 0;
            await rec.flush();
            if (maxRowid < startCursor) {
              // Source ROWID reset: cursor MUST NOT move backwards and reconcile remains pending for retry.
              expect(rec.cursor).toBe(startCursor);
              expect(db.getBridgeCursor(target)).toBe(startCursor);
              expect(rec.pending).toBeGreaterThan(0);
              expect(rec.lastReconcileAt).toBeNull();
            } else {
              expect(rec.cursor).toBe(maxRowid);
              expect(rec.pending).toBe(0);
              expect(rec.lastReconcileAt).toBe(NOW);
              const postedGuids = new Set(
                ingest.calls.filter((c) => c.kind === "messages").flatMap((c) => c.body.messages.map((m) => m.guid)),
              );
              for (const id of rowids) {
                if (id > startCursor) expect(postedGuids.has(`m-${id}`)).toBe(true);
              }
              // When already at max, no unnecessary ROWID window query or extra checkpoint should occur.
              if (startCursor === maxRowid) {
                const syncCalls = ingest.calls.filter((c) => c.kind === "sync");
                expect(syncCalls).toHaveLength(1);
                expect(syncCalls[0]!.body).toEqual({ key: "continuous", cursor: String(maxRowid), lastReconcileAt: NOW });
              }
            }
          } finally {
            rec.stop();
          }
        },
      ),
      { numRuns: 35 },
    );
  });

  test("rejects out-of-range ROWIDs (<= after or > through), missing latest ROWID, and missing inventory messages without advancing cursor", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    stops.push(() => { log.mockRestore(); warn.mockRestore(); });

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<"eq-after" | "below-after" | "above-through" | "bad-latest">("eq-after", "below-after", "above-through", "bad-latest"),
        async (fault) => {
          const { writer, bb, db } = makeFixture([
            { guid: "m5", originalROWID: 5, text: "a", dateCreated: NOW - 1000, chats: [{ guid: CHAT }] },
            { guid: "m10", originalROWID: 10, text: "b", dateCreated: NOW - 500, chats: [{ guid: CHAT }] },
          ]);
          const target = `${BASE_CONFIG.convexSiteUrl}|${BASE_CONFIG.bbUrl}`;
          const initialCursor = fault === "bad-latest" ? 0 : 5;
          if (initialCursor > 0) db.setBridgeCursor(target, initialCursor);
          const origQuery = bb.queryMessages.bind(bb);
          spyOn(bb, "queryMessages").mockImplementation(async (opts) => {
            if (opts.highestRowid) {
              if (fault === "bad-latest") return { ok: true, value: [{ guid: "bad", text: "no rowid" }] };
              return origQuery(opts);
            }
            if (opts.rowidRange && !opts.dateCreatedAfter) {
              const badId = fault === "eq-after" ? 5 : fault === "below-after" ? 4 : 11;
              return { ok: true, value: [{ guid: "bad-range", originalROWID: badId, text: "bad", dateCreated: NOW - 500, chats: [{ guid: CHAT }] }] };
            }
            return origQuery(opts);
          });
          const rec = new ReconcileBridge(writer, BASE_CONFIG, { chatDbPath: "/nonexistent/chat.db", now: () => NOW });
          try {
            await rec.flush();
            expect(rec.cursor).toBe(initialCursor);
            expect(db.getBridgeCursor(target)).toBe(initialCursor > 0 ? initialCursor : null);
            expect(rec.pending).toBeGreaterThan(0);
          } finally {
            rec.stop();
          }
        },
      ),
      { numRuns: 16 },
    );

    // Missing inventory message in chat.db must reject and hold cursor.
    const dir = await mkdtemp(join(tmpdir(), "comma-reconcile-missing-"));
    dirs.push(dir);
    const chatDbPath = join(dir, "chat.db");
    const sqlite = new Database(chatDbPath);
    sqlite.exec("CREATE TABLE message (guid TEXT); INSERT INTO message (ROWID, guid) VALUES (1, 'present'), (2, 'vanished');");
    sqlite.close();
    const { writer, bb } = makeFixture([
      { guid: "present", originalROWID: 1, text: "ok", dateCreated: NOW - 1000, chats: [{ guid: CHAT }] },
    ]);
    spyOn(bb, "messageWithReactions").mockResolvedValue({ ok: true, value: [] });
    const rec = new ReconcileBridge(writer, BASE_CONFIG, { chatDbPath, now: () => NOW });
    try {
      await rec.flush();
      expect(rec.cursor).toBe(0);
      expect(rec.pending).toBeGreaterThan(0);
    } finally {
      rec.stop();
    }
  });

  test("multi-window chat.db inventory, 1000-row pagination (catch-up and 24h rescan), exact 24h boundary, and event triggers", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const logInfo = spyOn(console, "log").mockImplementation(() => {});
    stops.push(() => { warn.mockRestore(); logInfo.mockRestore(); });
    const dir = await mkdtemp(join(tmpdir(), "comma-reconcile-inv-"));
    dirs.push(dir);
    const chatDbPath = join(dir, "chat.db");
    const sqlite = new Database(chatDbPath);
    // Row 500 is AT cursor (must be excluded by ROWID > cursor); 1000 is at window 1 upper bound (already in BB);
    // 1001 & 2005 are orphans in windows 2 and 3.
    sqlite.exec(`CREATE TABLE message (guid TEXT);
      INSERT INTO message (ROWID, guid) VALUES
        (400, 'below-cursor'),
        (500, 'at-cursor'),
        (1000, 'in-bb-win1'),
        (1500, 'orphan-win1-bound'),
        (1501, 'orphan-win2'),
        (2505, 'orphan-win3');`);
    sqlite.close();

    const { writer, bb, db, ingest } = makeFixture([
      { guid: "in-bb-win1", originalROWID: 1000, text: "seen", dateCreated: NOW - RESCAN_MS, chats: [{ guid: CHAT }] },
    ]);
    const target = `${BASE_CONFIG.convexSiteUrl}|${BASE_CONFIG.bbUrl}`;
    db.setBridgeCursor(target, 500);

    const fetchedGuids: string[] = [];
    const origReactions = bb.messageWithReactions.bind(bb);
    spyOn(bb, "messageWithReactions").mockImplementation(async (guid) => {
      fetchedGuids.push(guid);
      if (guid === "at-cursor" || guid === "below-cursor") return { ok: true, value: [] };
      if (guid.startsWith("orphan-")) {
        return { ok: true, value: [{ guid, text: guid, dateCreated: NOW - 1000, chats: [{ guid: CHAT }] }] };
      }
      return origReactions(guid);
    });

    const rec = new ReconcileBridge(writer, BASE_CONFIG, { chatDbPath, now: () => NOW });
    try {
      await rec.flush();
      expect(rec.cursor).toBe(2505);
      expect(fetchedGuids.sort()).toEqual(["orphan-win1-bound", "orphan-win2", "orphan-win3"]);
      const postedGuids = new Set(
        ingest.calls.filter((c) => c.kind === "messages").flatMap((c) => c.body.messages.map((m) => m.guid)),
      );
      expect(postedGuids.has("in-bb-win1")).toBe(true);
      expect(postedGuids.has("orphan-win1-bound")).toBe(true);
      expect(postedGuids.has("orphan-win2")).toBe(true);
      expect(postedGuids.has("orphan-win3")).toBe(true);
      expect(postedGuids.has("at-cursor")).toBe(false);
      expect(postedGuids.has("below-cursor")).toBe(false);

      // Event triggers: chat-read-status-changed requests reconcile; unrelated events (typing, new-message) do not.
      expect(rec.pending).toBe(0);
      bb.emit({ kind: "typing", chatGuid: CHAT, display: true });
      expect(rec.pending).toBe(0);
      bb.emit({ kind: "new-message", message: { guid: "x" } });
      expect(rec.pending).toBe(0);
      bb.emit({ kind: "chat-read-status-changed" });
      expect(rec.pending).toBe(1);
      await rec.flush();
      expect(rec.pending).toBe(0);
    } finally {
      rec.stop();
    }

    // 1000-row pagination on BOTH catch-up loop and 24h rescan loop + exact RESCAN_MS boundary.
    const { writer: w2, bb: bb2, ingest: ing2 } = makeFixture([]);
    const page1Catchup: BBMessage[] = Array.from({ length: 1000 }, (_, i) => ({
      guid: `p1-${i}`,
      originalROWID: i + 1,
      text: "a",
      dateCreated: NOW - RESCAN_MS,
      chats: [{ guid: CHAT }],
    }));
    const page2Catchup: BBMessage[] = [{
      guid: "p2-tail",
      originalROWID: 1000,
      text: "tail",
      dateCreated: NOW - RESCAN_MS,
      chats: [{ guid: CHAT }],
    }];
    const rescanPage1: BBMessage[] = Array.from({ length: 1000 }, (_, i) => ({
      guid: `p1-${i}`,
      originalROWID: i + 1,
      text: "a",
      dateCreated: NOW - RESCAN_MS,
      chats: [{ guid: CHAT }],
    }));
    const rescanPage2: BBMessage[] = [{
      guid: "p2-tail",
      originalROWID: 1000,
      text: "tail-edited-at-exact-24h",
      dateCreated: NOW - RESCAN_MS,
      chats: [{ guid: CHAT }],
    }];
    const seenOffsets: { kind: "catchup" | "rescan"; offset: number; afterDate?: number }[] = [];
    spyOn(bb2, "queryMessages").mockImplementation(async (opts) => {
      if (opts.highestRowid) return { ok: true, value: [page2Catchup[0]!] };
      const offset = opts.offset ?? 0;
      if (opts.dateCreatedAfter !== undefined) {
        seenOffsets.push({ kind: "rescan", offset, afterDate: opts.dateCreatedAfter });
        if (offset < 0) throw new Error("negative offset");
        // Only return messages whose dateCreated > opts.dateCreatedAfter.
        const rows = offset === 0 ? rescanPage1 : offset === 1000 ? rescanPage2 : [];
        return { ok: true, value: rows.filter((m) => (m.dateCreated ?? 0) > opts.dateCreatedAfter!) };
      }
      seenOffsets.push({ kind: "catchup", offset });
      if (offset < 0) throw new Error("negative offset");
      return { ok: true, value: offset === 0 ? page1Catchup : offset === 1000 ? page2Catchup : [] };
    });

    const rec2 = new ReconcileBridge(w2, BASE_CONFIG, { chatDbPath: "/nonexistent/chat.db", now: () => NOW });
    try {
      await rec2.flush();
      expect(rec2.cursor).toBe(1000);
      expect(seenOffsets.filter((s) => s.kind === "catchup").map((s) => s.offset)).toEqual([0, 1000]);
      expect(seenOffsets.filter((s) => s.kind === "rescan").map((s) => s.offset)).toEqual([0, 1000]);
      const postedTail = ing2.calls
        .filter((c) => c.kind === "messages")
        .flatMap((c) => c.body.messages)
        .filter((m) => m.guid === "p2-tail");
      expect(postedTail.map((m) => m.text)).toEqual(["tail", "tail-edited-at-exact-24h"]);
    } finally {
      rec2.stop();
    }
  });
});
