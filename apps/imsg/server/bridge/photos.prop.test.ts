import { afterEach, describe, expect, spyOn, test } from "bun:test";
import fc from "fast-check";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OverlayDb } from "../db";
import { FakeIngest } from "./fake-ingest";
import { PhotoMirror } from "./photos";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const HEIC = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 1, 2]);

describe("PhotoMirror property tests and bug history", () => {
  // Bug history: a0fdb859 — bridge health reports linked contact photos (matched + pending = total; restart keeps uploadedThisRun = 0).
  test("[a0fdb859] matched + pending equals total .img files, counts are non-negative, and restart preserves matched without re-uploading", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 12 }),
            format: fc.constantFrom<"png" | "jpeg" | "heic">("png", "jpeg", "heic"),
            linksToPerson: fc.boolean(),
          }),
          { minLength: 0, maxLength: 10 },
        ),
        async (specs) => {
          const dir = await mkdtemp(join(tmpdir(), "comma-photos-prop-"));
          dirs.push(dir);
          const dbPath = join(dir, "overlay.db");
          const unique = new Map<string, (typeof specs)[number]>();
          for (const s of specs) {
            const address = `addr${s.id}`;
            if (!unique.has(address)) unique.set(address, s);
          }
          for (const [address, s] of unique) {
            const bytes = s.format === "png" ? PNG : s.format === "heic" ? HEIC : JPEG;
            await Bun.write(join(dir, `${address}.img`), bytes);
          }
          await Bun.write(join(dir, "ignored.txt"), "not an avatar");

          const ingest = new FakeIngest();
          const origPost = ingest.post.bind(ingest);
          spyOn(ingest, "post").mockImplementation((async (kind: string, body: never) => {
            if (kind === "photo") {
              const addr = (body as { address: string }).address;
              return unique.get(addr)?.linksToPerson ?? false;
            }
            return origPost(kind as never, body);
          }) as never);

          const totalFiles = unique.size;
          const expectedMatched = [...unique.values()].filter((s) => s.linksToPerson).length;
          const expectedPending = totalFiles - expectedMatched;

          const first = new PhotoMirror(new OverlayDb(dbPath), ingest, dir);
          try {
            await first.flush();
            expect(first.matched).toBe(expectedMatched);
            expect(first.pending).toBe(expectedPending);
            expect(first.matched + first.pending).toBe(totalFiles);
            expect(first.uploaded).toBe(totalFiles);
            expect(first.matched).toBeGreaterThanOrEqual(0);
            expect(first.pending).toBeGreaterThanOrEqual(0);
          } finally {
            first.stop();
          }

          // Restarting against the persisted OverlayDb skips uploads by hash (uploaded === 0) while still reporting matched!
          const uploadsBeforeRestart = ingest.uploads.length;
          const restarted = new PhotoMirror(new OverlayDb(dbPath), ingest, dir);
          try {
            await restarted.flush();
            expect(restarted.uploaded).toBe(0);
            expect(ingest.uploads.length).toBe(uploadsBeforeRestart);
            expect(restarted.matched).toBe(expectedMatched);
            expect(restarted.pending).toBe(expectedPending);
            expect(restarted.matched + restarted.pending).toBe(totalFiles);
          } finally {
            restarted.stop();
          }
        },
      ),
      { numRuns: 20 },
    );
  });
});
