import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { VERSION_FILE, versionSource, viewFiles, viewsVersion } from "../../scripts/views-version";

describe("the name of the view code", () => {
  test("is current: after changing what a screen shows, run `bun scripts/views-version.ts`", () => {
    expect(readFileSync(VERSION_FILE, "utf8")).toBe(versionSource(viewsVersion()));
  });

  test("covers the rows, the names and the rules shared with the app", () => {
    expect(viewFiles()).toEqual(expect.arrayContaining([
      "convex/comma/views.ts", "convex/comma/conversationView.ts", "convex/identity/names.ts", "apps/imsg/shared/chat-state.ts",
    ]));
  });
});
