import { mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { safeAttachmentGuid } from "./attachment-guid";
import { downloadFailureReason } from "./bluebubbles";

/** Thread tiles render at most 260 CSS px wide; 2x covers retina. */
const WIDTHS = [260, 520, 1040] as const;
export type ThumbnailWidth = (typeof WIDTHS)[number];

export type ThumbnailResult = { ok: true; path: string } | { ok: false; reason: string };

/** GIFs keep their animation, so they are always served whole. */
export function canThumbnail(mimeType: string | null, filename: string | null): boolean {
  if (mimeType) return mimeType.startsWith("image/") && mimeType !== "image/gif";
  return /\.(jpe?g|png|heic|heif|tiff?|webp|bmp)$/i.test(filename ?? "");
}

const SIPS_TIMEOUT_MS = 30_000;

async function sips(args: string[], timeoutMs = SIPS_TIMEOUT_MS): Promise<{ ok: true; out: string } | { ok: false; timedOut: boolean }> {
  const proc = (() => {
    try {
      return Bun.spawn(["sips", ...args], { stdout: "pipe", stderr: "ignore" });
    } catch {
      return null;
    }
  })();
  if (!proc) return { ok: false, timedOut: false };
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try { proc.kill(9); } catch { /* Process already exited. */ }
  }, timeoutMs);
  timer.unref();
  try {
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return !timedOut && code === 0 ? { ok: true, out } : { ok: false, timedOut };
  } finally {
    clearTimeout(timer);
  }
}

const inFlight = new Map<string, Promise<ThumbnailResult>>();

/**
 * Produces a small JPEG (long edge at most `width`, never upscaled) for an
 * image attachment, cached on disk by guid and width.
 */
export function thumbnailAttachment(
  guid: string,
  width: ThumbnailWidth,
  download: () => Promise<Response>,
  cacheDir = ".cache/attachments",
): Promise<ThumbnailResult> {
  const outPath = join(cacheDir, `${safeAttachmentGuid(guid)}.w${width}.jpg`);
  const active = inFlight.get(outPath);
  if (active) return active;
  const pending = render(outPath, width, download, cacheDir).finally(() => inFlight.delete(outPath));
  inFlight.set(outPath, pending);
  return pending;
}

async function render(
  outPath: string,
  width: ThumbnailWidth,
  download: () => Promise<Response>,
  cacheDir: string,
): Promise<ThumbnailResult> {
  if (await Bun.file(outPath).exists()) return { ok: true, path: outPath };

  const res = await download();
  if (!res.ok) return { ok: false, reason: await downloadFailureReason(res) };

  mkdirSync(cacheDir, { recursive: true });
  const stamp = `${process.pid}-${crypto.randomUUID()}`;
  const inPath = `${outPath}.${stamp}.in`;
  const tmpOut = `${outPath}.${stamp}.jpg`;
  try {
    await Bun.write(inPath, await res.arrayBuffer());
    // sips exits 0 on unreadable input and prints "<nil>", so a missing number is the failure signal.
    const probed = await sips(["-g", "pixelWidth", "-g", "pixelHeight", inPath]);
    if (!probed.ok) return { ok: false, reason: probed.timedOut ? "thumbnail timed out" : "not a readable image" };
    const dims = [...probed.out.matchAll(/pixel(?:Width|Height): (\d+)/g)].map((m) => Number(m[1]));
    if (dims.length === 0) return { ok: false, reason: "not a readable image" };
    const resize = Math.max(...dims) > width ? ["-Z", String(width)] : [];
    const converted = await sips(["-s", "format", "jpeg", "-s", "formatOptions", "70", ...resize, inPath, "--out", tmpOut]);
    if (!converted.ok) return { ok: false, reason: converted.timedOut ? "thumbnail timed out" : "thumbnail conversion failed" };
    renameSync(tmpOut, outPath);
    return { ok: true, path: outPath };
  } finally {
    rmSync(inPath, { force: true });
    rmSync(tmpOut, { force: true });
  }
}
