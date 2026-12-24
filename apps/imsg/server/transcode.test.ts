import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { transcodeAttachment } from "./transcode";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "comma-transcode-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("transcodeAttachment", () => {
  test("returns null and cleans up all temp files when conversion fails on invalid bytes", async () => {
    const dir = tempDir();
    let downloads = 0;
    const download = async () => {
      downloads++;
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    };
    expect(await transcodeAttachment("bad-heic", "image/heic", "photo.heic", download, dir)).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
    // Must not cache a partial/corrupt output on disk.
    expect(await transcodeAttachment("bad-heic", "image/heic", "photo.heic", download, dir)).toBeNull();
    expect(downloads).toBe(2);
  });

  test("returns null without calling download for formats that need no transcode", async () => {
    const dir = tempDir();
    let called = false;
    const result = await transcodeAttachment("ok-jpg", "image/jpeg", "photo.jpg", async () => {
      called = true;
      return new Response("x");
    }, dir);
    expect(result).toBeNull();
    expect(called).toBe(false);
  });
});
