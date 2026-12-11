/**
 * Ratchet on metric 1d: the JS a first visit downloads before the list can paint, brotli-compressed.
 * Reads a built web export (default: the fixture build at e2e/fixture/dist; override with IMSG_BUNDLE_DIR)
 * and sums every <script src> in its index.html. Lazy chunks are excluded: they load on demand.
 *
 *   bun run fixture:build && bun test ./scripts/bundle-size.ratchet.ts
 *
 * Kept out of the default `bun test` run because it needs a build. Lower CEILING_BYTES when a change
 * shrinks the bundle. Raise it only as a deliberate call, with the new baseline recorded below.
 */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

/**
 * 2026-12-11, NBR H7 (defer Metro's async-only __common chunk via post-export.ts + async-require.web.ts,
 * splitting UnknownSenderBanner behind its own lazy chunk so entry has zero static deps on __common):
 * 209,974 bytes brotli (-56.5% vs 483,164 baseline), plus ~1%.
 *
 * 2026-12-11, NBR H5 (migrate 3 RN Animated callers to Reanimated, shim expo-location/image-picker/document-picker
 * + sounds.web.ts, defer ActionSheet/Lightbox/UnknownSenderBanner/ConversationFiltersPanel and non-index routes,
 * remove 3s preloadSurfaces dump): 239,517 bytes brotli (-50.4% vs 483,164 baseline), plus ~1%.
 *
 * 2026-12-11, NBR H4 (subsetted web Ionicons + BricolageGrotesque fonts + lightweight web Ionicons, expo-font,
 * and react-native-safe-area-context shims): 262,504 bytes brotli, plus ~1%.
 *
 * 2026-12-11, NBR H3 (pure-JS date formatting + web-native shims for react-native-svg, expo-image, expo-video,
 * expo-audio, expo-clipboard, expo-haptics, expo-status-bar, expo-linking, expo-file-system/legacy): 276,300 bytes brotli, plus ~1%.
 *
 * 2026-12-11, NBR H2 (lightweight web History-API router replacing expo-router/react-navigation on web): 311,403 bytes brotli, plus ~1%.
 *
 * 2026-12-11, NBR H1 (lightweight web Reanimated + worklets runtime): 410,172 bytes brotli, plus ~1%.
 *
 * 2026-11-09, the compose sheet (audit 3.5): 482,723 bytes brotli, plus about 1%. compose-sheet.tsx is shared by the
 * new-message, forward and Mail chunks, so Metro puts it in __common, which loads on the first visit (+1.5 KB).
 * Raising it here was pre-approved.
 *
 * Before that, 2026-11-09, flow-audit fixes on top of Later and Follow up (#114) and the thread polish (#118): 476,448 bytes brotli,
 * plus about 1%. The audit fixes added about 1.5 KB to the shell (Mail's keyboard runtime, the Esc closers, the one
 * badge count); with #114 and #118 the build passed the old ceiling. Raising it here was pre-approved.
 *
 * Before that, 2026-11-09 fixture build: 470,154 bytes brotli across entry, __common and the Metro runtime, plus about 1%.
 * Raised from 470,000 (the 2026-11-07 build of 464,836 plus 1%) when Gmail attachments, reply all, forward and
 * new email landed: Mail's agent pane wiring and the new-email command sit in the shell. Milad judged the
 * ceiling arbitrary next to feature work and approved raising it; the composer's picker and uploader stay lazy.
 */
const CEILING_BYTES = 212_500;
const DEFERRED_COMMON_CEILING_BYTES = 32_000;

const exportDirectory = process.env.IMSG_BUNDLE_DIR ?? join(import.meta.dir, "../e2e/fixture/dist");

async function brotliSize(filePath: string): Promise<number> {
  const precompressed = Bun.file(`${filePath}.br`);
  return await precompressed.exists()
    ? precompressed.size
    : brotliCompressSync(await Bun.file(filePath).bytes(), { params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY } }).length;
}

export async function firstVisitScriptBytes(directory: string): Promise<{ file: string; brotli: number }[]> {
  const html = await Bun.file(join(directory, "index.html")).text();
  const sources = [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((match) => match[1]!);
  if (sources.length === 0) throw new Error(`no <script src> in ${directory}/index.html`);
  return Promise.all(sources.map(async (source) => ({
    file: source,
    brotli: await brotliSize(join(directory, source)),
  })));
}

test("first-visit JS stays under the brotli ceiling", async () => {
  expect(existsSync(join(exportDirectory, "index.html")), `no web export at ${exportDirectory}; run bun run fixture:build`).toBe(true);
  const scripts = await firstVisitScriptBytes(exportDirectory);
  const total = scripts.reduce((sum, script) => sum + script.brotli, 0);
  console.log(`first-visit JS ${total} bytes brotli (ceiling ${CEILING_BYTES}): ${scripts.map((s) => `${s.file.split("/").pop()} ${s.brotli}`).join(", ")}`);
  expect(total).toBeLessThanOrEqual(CEILING_BYTES);

  const html = await Bun.file(join(exportDirectory, "index.html")).text();
  const deferredCommon = html.match(/<meta[^>]*name="comma-common-chunk"[^>]*content="([^"]+)"/)?.[1];
  if (deferredCommon) {
    const commonBytes = await brotliSize(join(exportDirectory, deferredCommon));
    console.log(`deferred __common ${commonBytes} bytes brotli (ceiling ${DEFERRED_COMMON_CEILING_BYTES}): ${deferredCommon.split("/").pop()}`);
    expect(commonBytes).toBeLessThanOrEqual(DEFERRED_COMMON_CEILING_BYTES);
  }
});
