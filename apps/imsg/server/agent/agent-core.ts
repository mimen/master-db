#!/usr/bin/env bun
/**
 * Keeps a vendored copy of this directory's runner core equal to the canonical files plus a declared patch.
 * This repository is the canonical home and has no manifest; the script lives here so that every repository
 * vendoring the core copies one version of it, beside two files of its own:
 *
 *   agent-core.json   { repo, commit, files }: the canonical commit, and each vendored file's path from the
 *                     repository root mapped to its canonical path
 *   agent-core.patch  every difference between those files and canonical, as one git patch
 *
 *   bun agent-core.ts check          fails unless every listed file is canonical plus the patch; CI runs this
 *   bun agent-core.ts patch          rewrites the patch from the files as they are, declaring a local change
 *   bun agent-core.ts sync <commit>  moves to another canonical commit and carries the patch over
 */
import { $ } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const manifestPath = join(import.meta.dir, "agent-core.json");
const patchPath = join(import.meta.dir, "agent-core.patch");
const manifest = await Bun.file(manifestPath).json() as { repo: string; commit: string; files: Record<string, string> };
const [mode = "check", commit = manifest.commit] = Bun.argv.slice(2);
const source = `${manifest.repo} at ${commit}`;
const root = (await $`git -C ${import.meta.dir} rev-parse --show-toplevel`.text()).trim();
const work = mkdtempSync(join(tmpdir(), "agent-core-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
const fail = (message: string): never => {
  console.error(`agent-core: ${message}`);
  process.exit(1);
};

// a/ holds canonical under the local names, b/ the local files, and c/ canonical with the patch applied.
for (const [local, path] of Object.entries(manifest.files)) {
  const response = await fetch(`https://raw.githubusercontent.com/${manifest.repo}/${commit}/${path}`);
  if (!response.ok) fail(`${source} has no ${path}: HTTP ${response.status}`);
  await Bun.write(join(work, "a", local), await response.text());
  await Bun.write(join(work, "b", local), await Bun.file(join(root, local)).text().catch(() => ""));
}
await $`cp -R a c`.cwd(work);
if (mode !== "patch" && (await Bun.file(patchPath).text()).trim() && (await $`git apply -p1 ${patchPath}`.cwd(join(work, "c")).nothrow()).exitCode) {
  fail(`agent-core.patch does not apply to ${source}. Bring the listed files over by hand, then run "patch".`);
}
if (mode === "check") {
  const drift = (await $`git diff --no-index --no-color --no-ext-diff --stat c b`.cwd(work).nothrow().text()).trim();
  if (drift) fail(`these files are not ${source} plus agent-core.patch:\n${drift}\nA change to the core belongs in ${manifest.repo}, then "sync <commit>" here. A change for this copy alone is declared with "patch".`);
  console.log(`agent-core: ${Object.keys(manifest.files).length} files are ${source} plus the patch`);
} else {
  if (mode === "sync") {
    await $`cp -R c/. b/ && cp -R c/. ${root}/`.cwd(work);
    await Bun.write(manifestPath, `${JSON.stringify({ ...manifest, commit }, null, 2)}\n`);
  }
  await Bun.write(patchPath, await $`git diff --no-index --no-color --no-ext-diff --no-prefix --full-index a b`.cwd(work).nothrow().text());
  console.log(`agent-core: agent-core.patch rewritten against ${source}`);
}
