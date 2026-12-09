import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { expect, test } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const files = execFileSync("git", ["ls-files", "*.ts", "*.tsx", "*.mts", "*.cts"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((file) => file && !/(^|\/)(_generated|node_modules|dist|build|vendor)\/|\.d\.ts$/.test(file));
const source = (file: string) => readFileSync(`${root}/${file}`, "utf8");

// Every suppression left in the repo, with why it stays. Removing one means deleting its line here.
const allowedSuppressions: Record<string, number> = {
  // Keyed on the attachments' guids: `wanted` is rebuilt every render, and refetching on each would reload every image.
  "apps/imsg/client/src/components/mail-workspace.tsx": 1,
  // Compile-time assertions: these lines must fail to typecheck, so the directive is the test.
  "apps/imsg/client/src/components/ui/icon-button.test.ts": 1,
  "apps/imsg/client/src/lib/convex-api.test.ts": 2,
};

test("no explicit any in TypeScript sources", () => {
  const found = files.flatMap((file) => {
    const sourceFile = ts.createSourceFile(file, source(file), ts.ScriptTarget.Latest, true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const lines: string[] = [];
    const visit = (node: ts.Node): void => {
      if (node.kind === ts.SyntaxKind.AnyKeyword) {
        lines.push(`${file}:${sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return lines;
  });
  expect(found).toEqual([]);
});

test("type and lint suppressions stay at the allowed sites", () => {
  const directive = new RegExp(["@ts-(ignore|expect-error|nocheck)", "eslint-" + "disable"].join("|"), "g");
  const found = Object.fromEntries(
    files.map((file) => [file, source(file).match(directive)?.length ?? 0] as const).filter(([, count]) => count > 0),
  );
  expect(found).toEqual(allowedSuppressions);
});
