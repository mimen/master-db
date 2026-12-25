import { rmSync } from "node:fs";
import type { BlueBubbles } from "../bluebubbles";
import type { OverlayDb } from "../db";
import { canThumbnail, thumbnailAttachment } from "../thumbnail";
import { transcodeAttachment } from "../transcode";
import type { AttachmentRow, ConvexIngest, Results } from "./convex-ingest";
import { RetryWork } from "./retry";

/** GIFs keep their animation, so a small one is uploaded whole as its own thumbnail. */
const GIF_THUMB_LIMIT = 2 * 1024 * 1024;
const BATCH = 5;
/** Spread retries across ~52 minutes so iCloud downloads on BlueBubbles 1.9.9 finish before giving up. */
const DEFAULT_BACKOFF_MS = [5_000, 15_000, 45_000, 120_000, 300_000, 900_000, 1_800_000];
const DEFAULT_MAX_ATTEMPTS = 8;

type EnqueueInput = Pick<AttachmentRow, "guid" | "mimeType" | "filename" | "hideAttachment"> & {
  imessage?: { isOnDisk?: boolean };
  isOnDisk?: boolean;
};

/**
 * Uploads attachment media from the Mini to Convex file storage: every queued
 * thumbnail first, newest first, then originals. One upload at a time with a
 * pause between, so live traffic on the Mini's link isn't starved. Videos have
 * no thumbnail yet and upload only as originals.
 */
export class MediaWorker {
  private work: RetryWork;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  uploadedToday = 0;
  lastError: string | null = null;

  constructor(private deps: {
    bb: Pick<BlueBubbles, "downloadAttachment">;
    db: OverlayDb;
    ingest: Pick<ConvexIngest, "post" | "upload">;
    pauseMs?: number;
    backoffMs?: readonly number[];
    maxAttempts?: number;
    now?: () => number;
    isBusy?: () => boolean;
  }) {
    this.work = new RetryWork("media", () => this.drain());
  }

  private get maxAttempts(): number { return this.deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS; }
  private now(): number { return (this.deps.now ?? Date.now)(); }

  private scheduleWake(delayMs: number): void {
    if (this.stopped) return;
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null;
      if (!this.stopped) this.work.request();
    }, Math.max(10, delayMs));
    this.wakeTimer.unref();
  }

  /**
   * Queue visible attachments as the bridge mirrors them. Off-disk ones are included: the
   * BlueBubbles download makes Messages fetch them, and backoff + on-disk resets cover late arrivals.
   */
  enqueue(rows: EnqueueInput[], createdAt: number): void {
    const items = rows
      .filter((row) => !row.hideAttachment)
      .map((row) => ({
        guid: row.guid,
        mimeType: row.mimeType ?? null,
        filename: row.filename ?? null,
        createdAt,
        isOnDisk: (row.imessage?.isOnDisk ?? row.isOnDisk) === true,
      }));
    if (!items.length) return;
    this.deps.db.enqueueMedia(items);
    this.work.request();
  }

  /** Queues attachments mirrored before the worker existed (the initial backfill). Idempotent. */
  async seedFromConvex(): Promise<void> {
    let cursor: string | null = null;
    for (;;) {
      const page: Results["mediaBacklog"] = await this.deps.ingest.post("mediaBacklog", { cursor, limit: 500 });
      this.deps.db.enqueueMedia(page.items.map((item) => ({
        guid: item.guid, mimeType: item.mimeType ?? null, filename: item.filename ?? null, createdAt: item.createdAt,
      })));
      if (page.isDone) break;
      cursor = page.cursor;
    }
    this.work.request();
  }

  /** One-time copy of transcripts Whisper already produced. */
  async copyTranscripts(): Promise<void> {
    for (const { attachmentGuid, text } of this.deps.db.allTranscripts()) {
      await this.deps.ingest.post("transcript", { attachmentGuid, transcript: text });
    }
  }

  start(): void { this.work.request(); }
  async flush(): Promise<void> { await this.work.flush(); }
  counts(): { thumbsPending: number; originalsPending: number } { return this.deps.db.mediaCounts(this.now(), this.maxAttempts); }

  private async drain(): Promise<void> {
    const schedule = this.deps.backoffMs ?? DEFAULT_BACKOFF_MS;
    for (const stage of ["thumb", "original"] as const) {
      while (!this.stopped) {
        // Originals wait for due thumbnails and yield to live traffic; wake on a real timer, not RetryWork.request inside flush.
        if (stage === "original" && (this.counts().thumbsPending > 0 || this.deps.isBusy?.())) {
          this.scheduleWake(this.deps.pauseMs === 0 ? 50 : 5_000);
          return;
        }
        const items = this.deps.db.nextMedia(stage, BATCH, this.now(), this.maxAttempts);
        if (!items.length) break;
        for (const item of items) {
          if (this.stopped) return;
          try {
            await this.uploadOne(stage, item);
            this.deps.db.markMedia(item.guid, stage);
            this.uploadedToday++;
          } catch (error) {
            this.lastError = String(error);
            // A non-readable thumbnail (e.g. SVG or unsupported format) marks thumb_done without consuming original retries.
            if (stage === "thumb" && this.lastError.includes("not a readable image")) {
              this.deps.db.markMedia(item.guid, "thumb");
            } else {
              const delay = schedule[Math.min(item.attempts, schedule.length - 1)] ?? 0;
              this.deps.db.markMedia(item.guid, stage, this.lastError, delay > 0 ? this.now() + delay : 0);
            }
          }
          await Bun.sleep(this.deps.pauseMs ?? 250);
        }
      }
    }
    const nextAt = this.deps.db.nextMediaRetryAt(this.now(), this.maxAttempts);
    if (nextAt !== null) this.scheduleWake(Math.min(Math.max(nextAt - this.now(), 50), 60_000));
  }

  private async uploadOne(
    stage: "thumb" | "original",
    item: { guid: string; mimeType: string | null; filename: string | null },
  ): Promise<void> {
    const { bb, ingest } = this.deps;
    const download = () => bb.downloadAttachment(item.guid);
    if (stage === "thumb") {
      if (item.mimeType === "image/gif") {
        const response = await download();
        if (!response.ok) throw new Error(`download HTTP ${response.status}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        // A large GIF has no thumbnail; it shows from its original once that uploads.
        if (bytes.byteLength > GIF_THUMB_LIMIT) return;
        const storageId = await ingest.upload(bytes, "image/gif");
        await ingest.post("storage", { guid: item.guid, thumbStorageId: storageId as never });
        return;
      }
      if (!canThumbnail(item.mimeType, item.filename)) return;
      const thumb = await thumbnailAttachment(item.guid, 520, download);
      if (!thumb.ok) throw new Error(thumb.reason);
      const storageId = await ingest.upload(new Uint8Array(await Bun.file(thumb.path).arrayBuffer()), "image/jpeg");
      await ingest.post("storage", { guid: item.guid, thumbStorageId: storageId as never });
      rmSync(thumb.path, { force: true });
      return;
    }
    // HEIC/TIFF and CAF/AMR become browser-friendly JPEG/M4A first.
    const transcoded = await transcodeAttachment(item.guid, item.mimeType, item.filename, download);
    let bytes: Uint8Array;
    let contentType: string;
    if (transcoded) {
      bytes = new Uint8Array(await Bun.file(transcoded.path).arrayBuffer());
      contentType = transcoded.contentType;
    } else {
      const response = await download();
      if (!response.ok) throw new Error(`download HTTP ${response.status}`);
      bytes = new Uint8Array(await response.arrayBuffer());
      contentType = item.mimeType ?? response.headers.get("Content-Type") ?? "application/octet-stream";
    }
    const storageId = await ingest.upload(bytes, contentType);
    await ingest.post("storage", { guid: item.guid, originalStorageId: storageId as never });
    if (transcoded) rmSync(transcoded.path, { force: true });
  }

  stop(): void {
    this.stopped = true;
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }
    this.work.stop();
  }
}
