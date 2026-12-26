import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DEFAULT_EXPECTED_VISUAL_TEXT } from "./deploy-verify";

describe("deploy verification entrypoint", () => {
  test("is import-safe so verification only runs as a command", async () => {
    await expect(import("./deploy-verify")).resolves.toBeDefined();
  });

  test("default expected visual text matches the default landing view label", () => {
    const source = readFileSync(join(import.meta.dir, "../client/src/lib/inbox-model.ts"), "utf8");
    const viewsBlock = source.match(/export const VIEWS:[\s\S]*?=\s*\[([\s\S]*?)\];/)?.[1] ?? "";
    const labels = [...viewsBlock.matchAll(/label:\s*"([^"]+)"/g)].map((match) => match[1]!);
    expect(labels.length).toBeGreaterThan(0);
    expect(labels[0]).toBe(DEFAULT_EXPECTED_VISUAL_TEXT);
  });
});
