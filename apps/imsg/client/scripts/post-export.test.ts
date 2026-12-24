import { afterEach, describe, expect, test } from "bun:test";
import { version } from "convex";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Palette } from "../src/constants/tokens";
import { LOADING_SHELL_CSS, postExport } from "./post-export";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("postExport", () => {
  test("writes release identity into a caller-selected completed export", async () => {
    const root = mkdtempSync(join(tmpdir(), "comma-post-export-"));
    roots.push(root);
    writeFileSync(
      join(root, "index.html"),
      '<html><head><meta name="viewport" content="width=device-width"><title>Expo</title></head><body></body></html>',
    );

    await postExport(root, "a".repeat(40));

    const html = await Bun.file(join(root, "index.html")).text();
    expect(html).toContain('<meta name="comma-web-sha" content="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"/>');
    expect(html).toContain("manifest.webmanifest");
    expect(html).toContain("<title>Comma</title>");
    // Keyboard focus and pinch zoom stay available.
    expect(html).not.toContain("outline:none!important");
    expect(html).not.toContain("user-scalable=no");
  });

  test("a release names the device copy's worker in the page and saves it for offline use", async () => {
    const root = mkdtempSync(join(tmpdir(), "comma-post-export-"));
    roots.push(root);
    writeFileSync(join(root, "index.html"), "<html><head></head><body></body></html>");
    await postExport(root, "a".repeat(40), "https://example-123.convex.cloud", { serviceWorker: true });
    const html = await Bun.file(join(root, "index.html")).text();
    const worker = html.match(/<meta name="comma-copy-worker" content="([^"]+)"/)?.[1];
    expect(worker).toMatch(/^\/_expo\/static\/js\/web\/copy-worker-[0-9a-f]+\.js$/);
    expect(await Bun.file(join(root, worker!)).exists()).toBe(true);
    // Without it, a page opened offline would have no copy to read.
    expect(await Bun.file(join(root, "sw.js")).text()).toContain(worker!);
  });

  test("paints a loading shell on the empty root that respects reduced motion", async () => {
    const root = mkdtempSync(join(tmpdir(), "comma-post-export-"));
    roots.push(root);
    writeFileSync(join(root, "index.html"), '<html><head></head><body><div id="root"></div></body></html>');

    await postExport(root, undefined);

    const html = await Bun.file(join(root, "index.html")).text();
    expect(html).toContain("body{margin:0}");
    expect(html).toContain(`#root:empty{background:${Palette.light.background}}`);
    expect(html).toContain(`@media (prefers-color-scheme:dark){#root:empty{background:${Palette.dark.background}}`);
    expect(html).toContain("@media (prefers-reduced-motion:reduce){#root:empty::before{animation:none;opacity:.4}}");
    // Three dots: the dot itself plus two box-shadow copies.
    expect(html).toContain("transform:translateX(-11px)");
    expect(html).toContain("22px 0 currentColor");
  });

  test("starts the Convex socket and token request ahead of the bundle", async () => {
    const root = mkdtempSync(join(tmpdir(), "comma-post-export-"));
    roots.push(root);
    writeFileSync(join(root, "index.html"), '<html><head><script src="/entry.js" defer></script></head><body></body></html>');

    await postExport(root, undefined, "https://example-123.convex.cloud");
    await postExport(root, undefined, "https://example-123.convex.cloud");

    const html = await Bun.file(join(root, "index.html")).text();
    const boot = html.indexOf(`new WebSocket("wss://example-123.convex.cloud/api/${version}/sync")`);
    expect(boot).toBeGreaterThan(-1);
    expect(boot).toBeLessThan(html.indexOf('src="/entry.js"'));
    expect(html.indexOf('fetch("/api/convex-token"')).toBeLessThan(html.indexOf('src="/entry.js"'));
    expect(html.split("__commaBoot").length).toBe(2);
  });

  test("generates and registers /sw.js only when serviceWorker is enabled", async () => {
    const prod = mkdtempSync(join(tmpdir(), "comma-post-export-sw-"));
    roots.push(prod);
    mkdirSync(join(prod, "_expo/static/js/web"), { recursive: true });
    writeFileSync(join(prod, "_expo/static/js/web/entry-aaa.js"), "entry");
    writeFileSync(join(prod, "_expo/static/js/web/lazy-bbb.js"), "lazy");
    writeFileSync(join(prod, "index.html"), "<html><head></head><body></body></html>");

    await postExport(prod, "a".repeat(40), undefined, { serviceWorker: true });
    const prodHtml = await Bun.file(join(prod, "index.html")).text();
    expect(prodHtml).toContain('navigator.serviceWorker.register("/sw.js")');
    const sw = await Bun.file(join(prod, "sw.js")).text();
    expect(sw).toContain(`const VERSION = "${"a".repeat(40)}"`);
    expect(sw).toContain("/_expo/static/js/web/entry-aaa.js");
    expect(sw).toContain("/_expo/static/js/web/lazy-bbb.js");

    // Fixture / preview / default exports never emit or register /sw.js.
    const fixture = mkdtempSync(join(tmpdir(), "comma-post-export-nosw-"));
    roots.push(fixture);
    writeFileSync(join(fixture, "index.html"), "<html><head></head><body></body></html>");
    await postExport(fixture, "a".repeat(40));
    expect(await Bun.file(join(fixture, "index.html")).text()).not.toContain('register("/sw.js")');
    expect(await Bun.file(join(fixture, "sw.js")).exists()).toBe(false);
  });

  test("without a Convex URL the page has no boot script", async () => {
    const root = mkdtempSync(join(tmpdir(), "comma-post-export-"));
    roots.push(root);
    writeFileSync(join(root, "index.html"), "<html><head></head><body></body></html>");
    await postExport(root, undefined);
    expect(await Bun.file(join(root, "index.html")).text()).not.toContain("__commaBoot");
  });

  test("inlines small exported stylesheets to eliminate render-blocking CSS round-trips", async () => {
    const root = mkdtempSync(join(tmpdir(), "comma-post-export-css-"));
    roots.push(root);
    mkdirSync(join(root, "_expo/static/css"), { recursive: true });
    writeFileSync(join(root, "_expo/static/css/global-abc.css"), "body{font-family:sans-serif}");
    writeFileSync(
      join(root, "index.html"),
      '<html><head><link rel="preload" href="/_expo/static/css/global-abc.css" as="style"><link rel="stylesheet" href="/_expo/static/css/global-abc.css"></head><body></body></html>',
    );
    await postExport(root, undefined);
    const html = await Bun.file(join(root, "index.html")).text();
    expect(html).toContain("<style>body{font-family:sans-serif}</style>");
    expect(html).not.toContain('href="/_expo/static/css/global-abc.css"');
  });

  test("loading shell grounds match the app's light and dark backgrounds", async () => {
    expect(LOADING_SHELL_CSS).toContain(`#root:empty{background:${Palette.light.background}}`);
    expect(LOADING_SHELL_CSS).toContain(`(prefers-color-scheme:dark){#root:empty{background:${Palette.dark.background}}`);
  });

  test("defers an async-only __common chunk to meta[name=comma-common-chunk] and keeps it eager when entry depends on it", async () => {
    const root = mkdtempSync(join(tmpdir(), "comma-post-export-"));
    roots.push(root);
    const jsDir = join(root, "_expo/static/js/web");
    mkdirSync(jsDir, { recursive: true });
    writeFileSync(join(jsDir, "__common-abc.js"), "__d(function(){},500,[1]);\n");
    writeFileSync(
      join(jsDir, "entry-def.js"),
      '__d(function(){},0,{"0":1,"1":600,"paths":{"600":"/_expo/static/js/web/lazy.js"}});\n__r(0);\n',
    );
    writeFileSync(
      join(root, "index.html"),
      '<html><head></head><body><script src="/_expo/static/js/web/__common-abc.js" defer></script><script src="/_expo/static/js/web/entry-def.js" defer></script></body></html>',
    );

    await postExport(root, undefined);
    const deferred = await Bun.file(join(root, "index.html")).text();
    expect(deferred).not.toContain('src="/_expo/static/js/web/__common-abc.js"');
    expect(deferred).toContain('<meta name="comma-common-chunk" content="/_expo/static/js/web/__common-abc.js"/>');
    expect(deferred).toContain('src="/_expo/static/js/web/entry-def.js"');

    // When entry statically requires a module in __common, keep the <script> tag intact.
    const rootEager = mkdtempSync(join(tmpdir(), "comma-post-export-"));
    roots.push(rootEager);
    const jsDirEager = join(rootEager, "_expo/static/js/web");
    mkdirSync(jsDirEager, { recursive: true });
    writeFileSync(join(jsDirEager, "__common-abc.js"), "__d(function(){},500,[1]);\n");
    writeFileSync(join(jsDirEager, "entry-def.js"), "__d(function(){},0,[500]);\n__r(0);\n");
    writeFileSync(
      join(rootEager, "index.html"),
      '<html><head></head><body><script src="/_expo/static/js/web/__common-abc.js" defer></script><script src="/_expo/static/js/web/entry-def.js" defer></script></body></html>',
    );

    await postExport(rootEager, undefined);
    const eager = await Bun.file(join(rootEager, "index.html")).text();
    expect(eager).toContain('src="/_expo/static/js/web/__common-abc.js"');
    expect(eager).not.toContain("comma-common-chunk");
  });

  test("parses __common chunks with trailing sourceMappingURL comments and trims whitespace in convexUrl", async () => {
    const root = mkdtempSync(join(tmpdir(), "comma-post-export-sourcemap-"));
    roots.push(root);
    const jsDir = join(root, "_expo/static/js/web");
    mkdirSync(jsDir, { recursive: true });
    writeFileSync(join(jsDir, "__common-abc.js"), "__d(function(){},500,[1]);\n//# sourceMappingURL=__common-abc.js.map\n");
    writeFileSync(
      join(jsDir, "entry-def.js"),
      '__d(function(){},0,{"0":1,"1":600,"paths":{"600":"/_expo/static/js/web/lazy.js"}});\n__r(0);\n//# sourceMappingURL=entry-def.js.map\n',
    );
    writeFileSync(
      join(root, "index.html"),
      '<html><head></head><body><script src="/_expo/static/js/web/__common-abc.js" defer></script><script src="/_expo/static/js/web/entry-def.js" defer></script></body></html>',
    );

    await postExport(root, undefined, "  https://example-123.convex.cloud  ");
    const html = await Bun.file(join(root, "index.html")).text();
    expect(html).toContain('<meta name="comma-common-chunk" content="/_expo/static/js/web/__common-abc.js"/>');
    expect(html).toContain(`new WebSocket("wss://example-123.convex.cloud/api/${version}/sync")`);
  });
});
