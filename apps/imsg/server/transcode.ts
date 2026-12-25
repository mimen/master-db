import { mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { safeAttachmentGuid } from "./attachment-guid";

const CACHE_DIR = ".cache/attachments";
const TRANSCODE_TIMEOUT_MS = 60_000;

export interface TranscodeResult {
  path: string;
  contentType: string;
}

function needsImageTranscode(mimeType: string | null, filename: string | null): boolean {
  if (mimeType && /image\/(heic|heif|tiff)/i.test(mimeType)) return true;
  if (filename && /\.(heic|heif|tiff?)$/i.test(filename)) return true;
  return false;
}

function needsAudioTranscode(mimeType: string | null, filename: string | null): boolean {
  if (mimeType && /audio\/(x-caf|amr)/i.test(mimeType)) return true;
  if (filename && /\.(caf|amr)$/i.test(filename)) return true;
  return false;
}

async function run(cmd: string[], timeoutMs = TRANSCODE_TIMEOUT_MS): Promise<boolean> {
  const proc = (() => {
    try {
      return Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" });
    } catch {
      return null;
    }
  })();
  if (!proc) return false;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try { proc.kill(9); } catch { /* Process already exited. */ }
  }, timeoutMs);
  timer.unref();
  try {
    const code = await proc.exited;
    return !timedOut && code === 0;
  } finally {
    clearTimeout(timer);
  }
}

const inFlight = new Map<string, Promise<TranscodeResult | null>>();

/**
 * Converts browser-hostile formats (HEIC/TIFF images, CAF/AMR audio) to
 * JPEG / AAC-M4A via macOS's sips/afconvert, cached on disk by attachment guid.
 * Returns null when no transcode is needed or conversion fails.
 */
export function transcodeAttachment(
  guid: string,
  mimeType: string | null,
  filename: string | null,
  download: () => Promise<Response>,
  cacheDir = CACHE_DIR,
  timeoutMs = TRANSCODE_TIMEOUT_MS,
): Promise<TranscodeResult | null> {
  const image = needsImageTranscode(mimeType, filename);
  const audio = !image && needsAudioTranscode(mimeType, filename);
  if (!image && !audio) return Promise.resolve(null);

  const safeGuid = safeAttachmentGuid(guid);
  const outPath = join(cacheDir, `${safeGuid}.${image ? "jpg" : "m4a"}`);
  const contentType = image ? "image/jpeg" : "audio/mp4";
  const active = inFlight.get(outPath);
  if (active) return active;

  const pending = convert(outPath, contentType, image, filename, download, cacheDir, timeoutMs)
    .finally(() => inFlight.delete(outPath));
  inFlight.set(outPath, pending);
  return pending;
}

async function convert(
  outPath: string,
  contentType: string,
  image: boolean,
  filename: string | null,
  download: () => Promise<Response>,
  cacheDir: string,
  timeoutMs: number,
): Promise<TranscodeResult | null> {
  if (await Bun.file(outPath).exists()) return { path: outPath, contentType };

  const res = await download();
  if (!res.ok) return null;

  mkdirSync(cacheDir, { recursive: true });
  const ext = (filename?.split(".").pop() ?? (image ? "heic" : "caf")).replace(/[^A-Za-z0-9]/g, "") || (image ? "heic" : "caf");
  const stamp = `${process.pid}-${crypto.randomUUID()}`;
  const inPath = `${outPath}.${stamp}.orig.${ext}`;
  const tmpOut = `${outPath}.${stamp}.${image ? "jpg" : "m4a"}`;
  try {
    await Bun.write(inPath, await res.arrayBuffer());
    const ok = image
      ? await run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "85", inPath, "--out", tmpOut], timeoutMs)
      : await run(["afconvert", "-f", "m4af", "-d", "aac", inPath, tmpOut], timeoutMs);
    const outFile = Bun.file(tmpOut);
    if (!ok || !(await outFile.exists()) || outFile.size === 0) return null;
    renameSync(tmpOut, outPath);
    return { path: outPath, contentType };
  } finally {
    rmSync(inPath, { force: true });
    rmSync(tmpOut, { force: true });
  }
}
