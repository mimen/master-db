import { existsSync } from "node:fs";
import { join } from "node:path";
import { version as convexVersion } from "convex";

import { Palette } from "../src/constants/tokens";
import { bootScript, convexSocketUrl } from "../src/lib/boot-handoff";
import { collectPrecacheUrls, renderServiceWorker, swRegisterScript } from "./service-worker";

interface ParsedMetroChunk {
  readonly defined: ReadonlySet<number>;
  readonly staticDeps: ReadonlySet<number>;
}

/**
 * Extracts every module ID defined (`__d`) and every non-async dependency ID required by a Metro web chunk.
 * Async imports appear in Metro's `paths` map on the dependency object and are loaded via `__loadBundleAsync`.
 */
export function parseMetroChunk(source: string): ParsedMetroChunk {
  const defined = new Set<number>();
  const staticDeps = new Set<number>();
  for (const part of source.split(/(?:^|\n)__d\(/).slice(1)) {
    const cleaned = part
      .replace(/\n__r\([\s\S]*$/, "")
      .replace(/\r?\n\/\/[#@]\s*source(?:Mapping)?URL=[^\r\n]*\s*$/, "")
      .trimEnd();
    const match = cleaned.match(/\}\s*,\s*(\d+)\s*,\s*(\[[^\]]*\]|\{(?:[^{}]|\{[^{}]*\})*\})\s*\)\s*;?$/);
    if (!match) throw new Error(`Unparsed Metro module tail: ${cleaned.slice(-140)}`);
    defined.add(Number(match[1]));
    const depMap = JSON.parse(match[2]!) as unknown;
    if (Array.isArray(depMap)) {
      for (const id of depMap) {
        if (typeof id === "number") staticDeps.add(id);
      }
    } else if (depMap && typeof depMap === "object") {
      const record = depMap as Record<string, unknown>;
      const paths = record.paths && typeof record.paths === "object" ? (record.paths as Record<string, unknown>) : {};
      const asyncIds = new Set(Object.keys(paths).map(Number));
      for (const [key, value] of Object.entries(record)) {
        if (key !== "paths" && typeof value === "number" && !asyncIds.has(value)) staticDeps.add(value);
      }
    }
  }
  for (const match of source.matchAll(/(?:^|\n)__r\(\s*(\d+)\s*\)/g)) {
    staticDeps.add(Number(match[1]));
  }
  return { defined, staticDeps };
}

/**
 * Moves Expo's `__common` chunk from a boot `<script>` tag to `<meta name="comma-common-chunk">` when `entry`
 * has zero static (or pathless-async) dependencies on it. `async-require.web.ts` loads `__common` in parallel
 * with the first async chunk, keeping async-only shared modules off the first-visit critical path.
 */
export async function deferAsyncCommonChunk(html: string, outputDirectory: string): Promise<string> {
  const commonMatch = html.match(/<script[^>]*\ssrc="([^"]*__common-[^"]+\.js)"[^>]*><\/script>/);
  if (!commonMatch) return html;
  const commonHref = commonMatch[1]!;
  const commonPath = join(outputDirectory, commonHref);
  if (!existsSync(commonPath)) return html;

  const eagerHrefs = [...html.matchAll(/<script[^>]*\ssrc="([^"]+\.js)"[^>]*><\/script>/g)]
    .map((m) => m[1]!)
    .filter((href) => href !== commonHref);
  if (eagerHrefs.length === 0) return html;

  const eagerPaths = eagerHrefs.map((href) => join(outputDirectory, href));
  if (eagerPaths.some((p) => !existsSync(p))) return html;

  const [commonSource, ...eagerSources] = await Promise.all([
    Bun.file(commonPath).text(),
    ...eagerPaths.map((p) => Bun.file(p).text()),
  ]);
  const common = parseMetroChunk(commonSource);
  if (common.defined.size === 0) return html;
  for (const source of eagerSources) {
    const parsed = parseMetroChunk(source);
    for (const id of common.defined) {
      if (parsed.staticDeps.has(id)) return html;
    }
  }
  let next = html.replace(commonMatch[0], "");
  if (!next.includes('name="comma-common-chunk"')) {
    next = next.replace("</head>", `<meta name="comma-common-chunk" content="${commonHref}"/></head>`);
  }
  return next;
}

/** The device copy's worker (src/device-copy/worker.ts), built apart from the page's own scripts. */
export async function buildCopyWorker(outputDirectory: string): Promise<string> {
  const built = await Bun.build({ entrypoints: [join(import.meta.dir, "../src/device-copy/worker.ts")], target: "browser", minify: true });
  if (!built.success) throw new AggregateError(built.logs, "The device copy's worker didn't build");
  const source = await built.outputs[0]!.text();
  const href = `/_expo/static/js/web/copy-worker-${Bun.hash(source).toString(16)}.js`;
  await Bun.write(join(outputDirectory, href), source);
  return href;
}

const INLINE_CSS_MAX_BYTES = 8192;

/**
 * Inlines tiny exported CSS files (such as global-*.css, ~667 B) directly into index.html
 * so cold loads never pay a render-blocking stylesheet round-trip before first paint.
 */
export async function inlineSmallStylesheets(html: string, outputDirectory: string): Promise<string> {
  let next = html;
  for (const match of [...html.matchAll(/<link\s+rel="stylesheet"\s+href="(\/_expo\/static\/css\/[^"]+\.css)"\s*\/?>/g)]) {
    const tag = match[0];
    const href = match[1]!;
    const filePath = join(outputDirectory, href);
    if (!existsSync(filePath)) continue;
    const css = await Bun.file(filePath).text();
    if (Buffer.byteLength(css, "utf8") > INLINE_CSS_MAX_BYTES) continue;
    const escapedHref = href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    next = next.replace(new RegExp(`<link\\s+rel="preload"\\s+href="${escapedHref}"\\s+as="style"\\s*/?>\\s*`), "");
    next = next.replace(tag, () => `<style>${css}</style>`);
  }
  return next;
}

/**
 * Painted while #root is still empty. React's first commit fills #root and the
 * selector stops matching, so nothing has to remove it. Grounds read
 * Palette.background so the boot frame matches the first paint.
 */
export const LOADING_SHELL_CSS =
  "body{margin:0}" +
  `#root:empty{background:${Palette.light.background}}` +
  // Three dots like the typing indicator: one dot, two box-shadow copies, a bright step walking left to right.
  `#root:empty::before{content:'';margin:auto;width:7px;height:7px;border-radius:50%;color:${Palette.light.textTertiary};` +
  "background:currentColor;box-shadow:11px 0 color-mix(in srgb,currentColor 25%,transparent),22px 0 color-mix(in srgb,currentColor 25%,transparent);transform:translateX(-11px);opacity:.7;" +
  "animation:comma-boot 1.2s ease-in-out .4s infinite backwards}" +
  "@keyframes comma-boot{" +
  "0%,100%{background:currentColor;box-shadow:11px 0 color-mix(in srgb,currentColor 25%,transparent),22px 0 color-mix(in srgb,currentColor 25%,transparent)}" +
  "33%{background:color-mix(in srgb,currentColor 25%,transparent);box-shadow:11px 0 currentColor,22px 0 color-mix(in srgb,currentColor 25%,transparent)}" +
  "66%{background:color-mix(in srgb,currentColor 25%,transparent);box-shadow:11px 0 color-mix(in srgb,currentColor 25%,transparent),22px 0 currentColor}}" +
  `@media (prefers-color-scheme:dark){#root:empty{background:${Palette.dark.background}}#root:empty::before{color:${Palette.dark.textTertiary}}}` +
  "@media (prefers-reduced-motion:reduce){#root:empty::before{animation:none;opacity:.4}}";

/** Injects PWA head tags + a zoom-lock viewport into the exported SPA shell. */
export async function postExport(
  outputDirectory: string,
  webSha: string | undefined,
  convexUrl?: string,
  options?: { readonly serviceWorker?: boolean },
): Promise<void> {
const path = `${outputDirectory.replace(/\/$/, "")}/index.html`;
let html = await Bun.file(path).text();

// Replace Expo's default viewport with a safe-area-aware one.
html = html.replace(
  /<meta name="viewport"[^>]*\/?>/,
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>',
);

html = html.replace(/<title>[^<]*<\/title>/, "<title>Comma</title>");

const tags = [
  '<link rel="manifest" href="/manifest.webmanifest"/>',
  '<link rel="icon" href="/favicon.png" type="image/png"/>',
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png"/>',
  '<meta name="application-name" content="Comma"/>',
  '<meta name="apple-mobile-web-app-title" content="Comma"/>',
  '<meta name="apple-mobile-web-app-capable" content="yes"/>',
  '<meta name="mobile-web-app-capable" content="yes"/>',
  `<meta name="theme-color" content="${Palette.dark.background}" media="(prefers-color-scheme: dark)"/>`,
  `<meta name="theme-color" content="${Palette.light.background}" media="(prefers-color-scheme: light)"/>`,
  // 16px inputs stop iOS Safari from zooming on focus; fill the dynamic viewport so a
  // standalone PWA doesn't leave a white bar over the home-indicator area.
  "<style>input,textarea,select{font-size:16px!important}" +
    "@media (min-width:768px){input,textarea,select{font-size:13px!important}}" +
    "[data-tauri-drag-region]{-webkit-app-region:drag;app-region:drag}" +
    '[data-tauri-drag-region="false"],button,a,input,textarea,[role="button"]{-webkit-app-region:no-drag;app-region:no-drag}' +
    "html,body,#root{height:100dvh!important;min-height:100dvh!important}" +
    "html{touch-action:manipulation;-webkit-text-size-adjust:100%}" +
    // Svelte, track-less scrollbars everywhere — a thin thumb, no container.
    "::-webkit-scrollbar{width:7px;height:7px}" +
    "::-webkit-scrollbar-track{background:transparent;border:none}" +
    "::-webkit-scrollbar-thumb{background:rgba(140,140,150,0.4);border-radius:10px;border:none}" +
    "::-webkit-scrollbar-thumb:hover{background:rgba(140,140,150,0.6)}" +
    "::-webkit-scrollbar-corner{background:transparent}" +
    // NOTE: never put scrollbar-gutter on * — overflow:hidden elements count as
    // scroll containers, so every avatar circle reserves a phantom gutter.
    // The thread scroller gets its gutter directly in thread-view.
    "*{scrollbar-width:thin;scrollbar-color:rgba(140,140,150,0.4) transparent}" +
    LOADING_SHELL_CSS +
    "</style>",
].join("");

if (webSha && !html.includes('name="comma-web-sha"')) {
  html = html.replace("</head>", `<meta name="comma-web-sha" content="${webSha}"/></head>`);
}
// Ahead of the bundle's deferred script, so the socket and token overlap its download.
const trimmedConvexUrl = convexUrl?.trim();
if (trimmedConvexUrl && !html.includes("__commaBoot")) {
  html = html.replace("<head>", `<head><script>${bootScript(convexSocketUrl(trimmedConvexUrl, convexVersion))}</script>`);
}
// Named in the page, so a page and its worker are always from one build. The fixture has no Convex to copy.
if (trimmedConvexUrl && !html.includes("comma-copy-worker")) {
  html = html.replace("</head>", `<meta name="comma-copy-worker" content="${await buildCopyWorker(outputDirectory)}"/></head>`);
}
if (!html.includes("manifest.webmanifest")) {
  html = html.replace("</head>", `${tags}</head>`);
}
const installServiceWorker = Boolean(options?.serviceWorker && webSha);
if (installServiceWorker && !html.includes('register("/sw.js")')) {
  html = html.replace("</head>", `<script>${swRegisterScript()}</script></head>`);
}
html = await inlineSmallStylesheets(html, outputDirectory);
html = await deferAsyncCommonChunk(html, outputDirectory);
await Bun.write(path, html);
if (installServiceWorker && webSha) {
  const urls = collectPrecacheUrls(outputDirectory);
  await Bun.write(join(outputDirectory, "sw.js"), renderServiceWorker(webSha, urls));
}
console.log("PWA tags + zoom lock injected");
}

if (import.meta.main) {
  const outputDirectory = process.argv[2]
    ?? new URL("../dist", import.meta.url).pathname;
  const webSha = process.env.EXPO_PUBLIC_IMSG_WEB_SHA;
  const environment = process.env.EXPO_PUBLIC_IMSG_RELEASE_ENVIRONMENT;
  // Only release and preview builds stamp a SHA. The fixture build must not open production Convex.
  // Only production web exports install the service worker, never fixture, preview, dev, or iOS.
  await postExport(outputDirectory, webSha, webSha ? process.env.EXPO_PUBLIC_CONVEX_URL : undefined, {
    serviceWorker: environment === "production" && Boolean(webSha),
  });
}
