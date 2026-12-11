import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { OverlayDb } from "../db";
import { FakeIngest } from "./fake-ingest";
import { MediaWorker } from "./media";

function stubBb(files: Record<string, { bytes: number; type: string }>) {
  const downloads: string[] = [];
  return {
    downloads,
    downloadAttachment: (guid: string) => {
      downloads.push(guid);
      const file = files[guid];
      return Promise.resolve(
        file
          ? new Response(new Uint8Array(file.bytes), { headers: { "Content-Type": file.type } })
          : new Response("missing", { status: 404 }),
      );
    },
  };
}

describe("MediaWorker property tests and bug history", () => {
  // Bug history: 10a94dd4 — mirror visible attachments even when Messages has not downloaded them to disk (isOnDisk: false).
  test("[10a94dd4] enqueue queues every visible attachment regardless of isOnDisk, omits hidden ones, and is idempotent", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 30 }),
            isOnDisk: fc.boolean(),
            hideAttachment: fc.boolean(),
            mimeType: fc.constantFrom("video/mp4", "image/gif", "audio/mpeg"),
          }),
          { minLength: 1, maxLength: 20 },
        ),
        (specs) => {
          const unique = new Map<string, (typeof specs)[number]>();
          for (const s of specs) {
            const guid = `att-${s.id}`;
            if (!unique.has(guid)) unique.set(guid, s);
          }
          const rows = [...unique.entries()].map(([guid, s]) => ({
            guid,
            mimeType: s.mimeType,
            filename: `${guid}.bin`,
            isOnDisk: s.isOnDisk,
            hideAttachment: s.hideAttachment,
          }));
          const db = new OverlayDb(":memory:");
          const worker = new MediaWorker({ bb: stubBb({}), db, ingest: new FakeIngest(), pauseMs: 0 });
          try {
            worker.enqueue(rows, 1000);
            const first = db.nextMedia("original", 100).map((i) => i.guid).sort();
            const expected = rows.filter((r) => !r.hideAttachment).map((r) => r.guid).sort();
            expect(first).toEqual(expected);

            // Re-enqueuing the same batch is idempotent.
            worker.enqueue(rows, 1000);
            const second = db.nextMedia("original", 100).map((i) => i.guid).sort();
            expect(second).toEqual(expected);
            expect(worker.counts().thumbsPending).toBeGreaterThanOrEqual(0);
            expect(worker.counts().originalsPending).toBeGreaterThanOrEqual(0);
          } finally {
            worker.stop();
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  test("drain uploads every thumbnail before any original, newest first, and leaves zero pending on success", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            createdAt: fc.integer({ min: 1, max: 10_000 }),
            isGif: fc.boolean(),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        async (specs) => {
          const db = new OverlayDb(":memory:");
          const ingest = new FakeIngest();
          const files: Record<string, { bytes: number; type: string }> = {};
          const items = specs.map((s, idx) => {
            const guid = `m-${idx}`;
            const mimeType = s.isGif ? "image/gif" : "video/mp4";
            files[guid] = { bytes: 16, type: mimeType };
            return { guid, mimeType, filename: `${guid}.${s.isGif ? "gif" : "mp4"}`, createdAt: s.createdAt };
          });
          db.enqueueMedia(items);
          const worker = new MediaWorker({ bb: stubBb(files), db, ingest, pauseMs: 0 });
          try {
            worker.start();
            await worker.flush();
            const storageCalls = ingest.calls
              .filter((c) => c.kind === "storage")
              .map((c) => c.body as { guid: string; thumbStorageId?: string; originalStorageId?: string });
            const firstOriginalIdx = storageCalls.findIndex((c) => c.originalStorageId !== undefined);
            const lastThumbIdx = storageCalls.findLastIndex((c) => c.thumbStorageId !== undefined);
            if (firstOriginalIdx !== -1 && lastThumbIdx !== -1) {
              expect(lastThumbIdx).toBeLessThan(firstOriginalIdx);
            }
            // Originals arrive in non-increasing createdAt order.
            const createdByGuid = new Map(items.map((i) => [i.guid, i.createdAt]));
            const originalTimes = storageCalls
              .filter((c) => c.originalStorageId !== undefined)
              .map((c) => createdByGuid.get(c.guid)!);
            for (let i = 1; i < originalTimes.length; i++) {
              expect(originalTimes[i]!).toBeLessThanOrEqual(originalTimes[i - 1]!);
            }
            expect(worker.counts()).toEqual({ thumbsPending: 0, originalsPending: 0 });
          } finally {
            worker.stop();
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
