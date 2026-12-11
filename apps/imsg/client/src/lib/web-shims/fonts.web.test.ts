import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { isLoaded, loadAsync, resolveFontUri } from "./font.web";
import { IONICONS_GLYPH_MAP } from "./ionicons-glyphs.web";

const CLIENT_ROOT = join(import.meta.dir, "../../..");
const GLYPH_MAP_PATH = join(
  CLIENT_ROOT,
  "node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/Ionicons.json",
);

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTsFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".test.tsx")) {
      out.push(full);
    }
  }
  return out;
}

describe("web font shims and Ionicons subset", () => {
  test("IONICONS_GLYPH_MAP covers every Ionicon string literal referenced in client src/", () => {
    const official = JSON.parse(readFileSync(GLYPH_MAP_PATH, "utf8")) as Record<string, number>;
    const missing: string[] = [];
    const mismatched: string[] = [];

    for (const file of walkTsFiles(join(CLIENT_ROOT, "src"))) {
      if (file.endsWith("ionicons-glyphs.web.ts")) continue;
      const src = readFileSync(file, "utf8");
      for (const match of src.matchAll(/["']([a-z0-9-]+)["']/g)) {
        const name = match[1]!;
        if (!Object.hasOwn(official, name)) continue;
        if (!Object.hasOwn(IONICONS_GLYPH_MAP, name)) {
          missing.push(`${name} (${file.slice(CLIENT_ROOT.length + 1)})`);
        } else if (IONICONS_GLYPH_MAP[name] !== official[name]) {
          mismatched.push(name);
        }
      }
    }

    expect(missing).toEqual([]);
    expect(mismatched).toEqual([]);
  });

  test("font.web resolves URIs and loads FontFace into document.fonts", async () => {
    expect(resolveFontUri("/assets/font.ttf")).toBe("/assets/font.ttf");
    expect(resolveFontUri({ uri: "/assets/b.ttf" })).toBe("/assets/b.ttf");
    expect(resolveFontUri(123)).toBeNull();

    const added: Array<{ family: string; source: string }> = [];
    const hadFontFace = Object.prototype.hasOwnProperty.call(globalThis, "FontFace");
    const prevFontFace = Object.getOwnPropertyDescriptor(globalThis, "FontFace");
    const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, "document");
    const prevDocument = Object.getOwnPropertyDescriptor(globalThis, "document");

    class MockFontFace {
      constructor(readonly family: string, readonly source: string) {}
      async load() {
        return this;
      }
    }
    Object.defineProperty(globalThis, "FontFace", { configurable: true, writable: true, value: MockFontFace });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: { fonts: { add: (face: { family: string; source: string }) => added.push(face) } },
    });
    try {
      await loadAsync({ TestHeaderFont: "/assets/header.ttf" });
      expect(added).toEqual([{ family: "TestHeaderFont", source: 'url("/assets/header.ttf")' }]);
      expect(isLoaded("TestHeaderFont")).toBe(true);
    } finally {
      if (hadFontFace && prevFontFace) Object.defineProperty(globalThis, "FontFace", prevFontFace);
      else Reflect.deleteProperty(globalThis, "FontFace");
      if (hadDocument && prevDocument) Object.defineProperty(globalThis, "document", prevDocument);
      else Reflect.deleteProperty(globalThis, "document");
    }
  });
});
