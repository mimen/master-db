import { expect, test } from "bun:test";
import { OverlayDb } from "../db";
import { FakeIngest } from "./fake-ingest";
import { MediaWorker } from "./media";

/** A BlueBubbles download stub that serves fixed bytes per guid and records order. */
function bb(files: Record<string, { bytes: number; type: string }>) {
  const downloads: string[] = [];
  return {
    downloads,
    downloadAttachment: (guid: string) => {
      downloads.push(guid);
      const file = files[guid];
      return Promise.resolve(file
        ? new Response(new Uint8Array(file.bytes), { headers: { "Content-Type": file.type } })
        : new Response("missing", { status: 404 }));
    },
  };
}

const row = (guid: string, mimeType: string, extra: Partial<{ isOnDisk: boolean; hideAttachment: boolean }> = {}) => ({
  guid, mimeType, filename: guid, isOnDisk: true, hideAttachment: false, ...extra,
});

test("queues visible attachments, including ones Messages has not downloaded yet", () => {
  // BlueBubbles' download endpoint makes Messages fetch a not-yet-downloaded file,
  // so an off-disk attachment is still worth requesting.
  const db = new OverlayDb(":memory:");
  const worker = new MediaWorker({ bb: bb({}), db, ingest: new FakeIngest(), pauseMs: 0 });
  worker.enqueue([row("a", "video/mp4"), row("b", "video/mp4", { isOnDisk: false }), row("c", "video/mp4", { hideAttachment: true })], 1);
  expect(db.nextMedia("original", 10).map((item) => item.guid).sort()).toEqual(["a", "b"]);
  worker.stop();
});

test("drains every thumbnail before any original, newest first", async () => {
  const db = new OverlayDb(":memory:");
  const ingest = new FakeIngest();
  const source = bb({ old: { bytes: 10, type: "video/mp4" }, mid: { bytes: 10, type: "video/mp4" }, gif: { bytes: 10, type: "image/gif" } });
  const worker = new MediaWorker({ bb: source, db, ingest, pauseMs: 0 });
  db.enqueueMedia([
    { guid: "old", mimeType: "video/mp4", filename: "old.mp4", createdAt: 1 },
    { guid: "gif", mimeType: "image/gif", filename: "g.gif", createdAt: 3 },
    { guid: "mid", mimeType: "video/mp4", filename: "mid.mp4", createdAt: 2 },
  ]);
  worker.start();
  await worker.flush();
  // Videos have no thumbnail step; the GIF uploads whole as its thumbnail, then originals run newest first.
  expect(source.downloads).toEqual(["gif", "gif", "mid", "old"]);
  const storage: Record<string, string | undefined>[] = ingest.calls.filter((call) => call.kind === "storage").map((call) => call.body);
  expect(storage).toEqual([
    { guid: "gif", thumbStorageId: "storage-1" },
    { guid: "gif", originalStorageId: "storage-2" },
    { guid: "mid", originalStorageId: "storage-3" },
    { guid: "old", originalStorageId: "storage-4" },
  ]);
  expect(worker.counts()).toEqual({ thumbsPending: 0, originalsPending: 0 });
  worker.stop();
});

test("a failed download backs off, gives up after maxAttempts, and resets when observed on disk", async () => {
  let clock = 1_000;
  let available = false;
  const db = new OverlayDb(":memory:");
  const ingest = new FakeIngest();
  const source = {
    downloadAttachment: () => Promise.resolve(available
      ? new Response(new Uint8Array(10), { headers: { "Content-Type": "video/mp4" } })
      : new Response("missing", { status: 500 })),
  };
  const worker = new MediaWorker({
    bb: source, db, ingest, pauseMs: 0, backoffMs: [5_000, 15_000], maxAttempts: 3, now: () => clock,
  });
  db.enqueueMedia([{ guid: "gone", mimeType: "video/mp4", filename: "gone.mp4", createdAt: 1 }]);
  worker.start();
  await worker.flush();
  // Backing off: not due yet at clock=1000, so mediaCounts does not let it block other work.
  expect(worker.counts().originalsPending).toBe(0);
  clock += 5_000;
  expect(worker.counts().originalsPending).toBe(1);
  worker.start();
  await worker.flush();
  clock += 15_000;
  worker.start();
  await worker.flush();
  clock += 60_000;
  expect(worker.counts().originalsPending).toBe(0);
  expect(worker.lastError).toContain("500");

  // Re-observing the attachment on disk resets its attempts so the late iCloud download still uploads.
  available = true;
  worker.enqueue([row("gone", "video/mp4", { isOnDisk: true })], 1);
  await worker.flush();
  const storage: Record<string, string | undefined>[] = ingest.calls.filter((call) => call.kind === "storage").map((call) => call.body);
  expect(storage).toEqual([
    { guid: "gone", originalStorageId: "storage-1" },
  ]);
  worker.stop();
});

test("an original yielded to live traffic wakes on a timer and uploads once idle", async () => {
  const db = new OverlayDb(":memory:");
  const ingest = new FakeIngest();
  let busy = true;
  const worker = new MediaWorker({
    bb: bb({ vid: { bytes: 12, type: "video/mp4" } }), db, ingest, pauseMs: 0, isBusy: () => busy,
  });
  db.enqueueMedia([{ guid: "vid", mimeType: "video/mp4", filename: "vid.mp4", createdAt: 1 }]);
  worker.start();
  await worker.flush();
  expect(ingest.calls.filter((call) => call.kind === "storage")).toHaveLength(0);
  busy = false;
  await Bun.sleep(100);
  await worker.flush();
  expect(ingest.calls.filter((call) => call.kind === "storage")).toHaveLength(1);
  worker.stop();
});

test("exhausted thumbnail retries do not block uploading the original attachment", async () => {
  const db = new OverlayDb(":memory:");
  const ingest = new FakeIngest();
  const worker = new MediaWorker({
    bb: bb({ photo: { bytes: 16, type: "image/jpeg" } }),
    db,
    ingest,
    pauseMs: 0,
    maxAttempts: 2,
    backoffMs: [0],
  });
  db.enqueueMedia([{ guid: "photo", mimeType: "image/jpeg", filename: "photo.jpg", createdAt: 10 }]);
  db.markMedia("photo", "thumb", "thumbnail conversion failed", 0);
  db.markMedia("photo", "thumb", "thumbnail conversion failed", 0);
  expect(db.mediaCounts(Date.now(), 2)).toEqual({ thumbsPending: 0, originalsPending: 1 });
  worker.start();
  await worker.flush();
  const storage: Record<string, string | undefined>[] = ingest.calls.filter((call) => call.kind === "storage").map((call) => call.body);
  expect(storage).toEqual([{ guid: "photo", originalStorageId: "storage-1" }]);
  worker.stop();
});

test("seeding from Convex queues the backlog, and transcripts copy once", async () => {
  const db = new OverlayDb(":memory:");
  const ingest = new FakeIngest();
  ingest.backlog.push({ guid: "v1", mimeType: "video/mp4", filename: "v1.mp4", createdAt: 5, needsThumb: true, needsOriginal: true });
  db.setAttachmentTranscript("memo-1", "hello there");
  const worker = new MediaWorker({ bb: bb({}), db, ingest, pauseMs: 0 });
  await worker.seedFromConvex();
  await worker.copyTranscripts();
  expect(db.nextMedia("original", 10).map((item) => item.guid)).toEqual(["v1"]);
  expect(ingest.calls.filter((call) => call.kind === "transcript").map((call) => call.body))
    .toEqual([{ attachmentGuid: "memo-1", transcript: "hello there" }]);
  worker.stop();
});

test("failed GIF download schedules retry instead of marking thumb_done permanently", async () => {
  const db = new OverlayDb(":memory:");
  const ingest = new FakeIngest();
  let calls = 0;
  const worker = new MediaWorker({
    bb: { downloadAttachment: async () => { calls++; return new Response("unavailable", { status: 503 }); } },
    db,
    ingest,
    pauseMs: 0,
    backoffMs: [1000],
    maxAttempts: 3,
    now: () => 10_000,
  });
  worker.enqueue([{ guid: "gif-1", mimeType: "image/gif", filename: "anim.gif", hideAttachment: false, isOnDisk: true }], 1);
  await worker.flush();
  worker.stop();
  expect(calls).toBeGreaterThanOrEqual(1);
  expect(worker.uploadedToday).toBe(0);
  expect(worker.lastError).toContain("HTTP 503");
  expect(db.nextMediaRetryAt(10_000, 3)).toBe(11_000);
  expect(db.nextMedia("thumb", 10, 11_000, 3).map((item) => item.guid)).toEqual(["gif-1"]);
});
