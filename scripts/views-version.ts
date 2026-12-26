/**
 * Names the code that turns Comma's rows into what a screen shows: convex/comma/views.ts and all it imports.
 * The page and Convex each run that code, and are deployed apart. `apps/imsg/shared/views-version.ts` holds the name, and
 * convex/comma/viewsVersion.test.ts fails when it is out of date.
 *
 *   bun scripts/views-version.ts     writes the current name
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
export const VERSION_FILE = join(ROOT, "apps/imsg/shared/views-version.ts");
const IMPORTS = /(?:^|\n)\s*(?:import|export)\s+(?!type\s)(?:[^;"']*?\sfrom\s+)?["']([^"']+)["']/g;

/** Every file of ours that views.ts runs, found through its imports. Types leave nothing behind, so they do not count. */
export function viewFiles(): string[] {
  const found = new Set<string>();
  const visit = (file: string) => {
    if (found.has(file)) return;
    found.add(file);
    for (const [, spec] of readFileSync(file, "utf8").matchAll(IMPORTS)) {
      if (!spec!.startsWith(".") && !spec!.startsWith("@shared/")) continue;
      const base = spec!.startsWith(".") ? resolve(dirname(file), spec!) : join(ROOT, "apps/imsg/shared", spec!.slice("@shared/".length));
      if (base.includes("/_generated/")) continue;
      const path = [base, `${base}.ts`, join(base, "index.ts")].find((candidate) => candidate.endsWith(".ts") && existsSync(candidate));
      if (!path) throw new Error(`${relative(ROOT, file)} imports ${spec}, which was not found`);
      visit(path);
    }
  };
  visit(join(ROOT, "convex/comma/views.ts"));
  return [...found].map((file) => relative(ROOT, file)).sort();
}

export function viewsVersion(): string {
  const hash = createHash("sha256");
  for (const file of viewFiles()) hash.update(`${file}\0${readFileSync(join(ROOT, file), "utf8")}\0`);
  return hash.digest("hex").slice(0, 12);
}

export const versionSource = (version: string): string =>
  `/** Names the view code here. Written by \`bun scripts/views-version.ts\`, which says why it exists. */\nexport const VIEWS_VERSION = "${version}";\n`;

if (import.meta.main) {
  writeFileSync(VERSION_FILE, versionSource(viewsVersion()));
  console.log(readFileSync(VERSION_FILE, "utf8"));
}
