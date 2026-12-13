import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);

describe("beeper HTTP routes (REAP-35 stage 1)", () => {
  const routes = [
    ["/beeper/ingest", "retiredByReap35: beeper/ingest"],
    ["/beeper/attachments/discover", "retiredByReap35: beeper/attachments/discover"],
    ["/beeper/attachments/uploadUrl", "retiredByReap35: beeper/attachments/uploadUrl"],
    ["/beeper/attachments/record", "retiredByReap35: beeper/attachments/record"],
  ] as const;

  for (const [path, expected] of routes) {
    test(`POST ${path} returns 410 Gone without writing to the database`, async () => {
      const t = convexTest(schema, modules);
      const res = await t.fetch(path, {
        method: "POST",
        body: "{}",
      });

      expect(res.status).toBe(410);
      expect(await res.text()).toBe(expected);
      expect(await t.run((ctx) => ctx.db.query("beeper_accounts").collect())).toEqual([]);
      expect(await t.run((ctx) => ctx.db.query("beeper_chats").collect())).toEqual([]);
      expect(await t.run((ctx) => ctx.db.query("beeper_messages").collect())).toEqual([]);
      expect(await t.run((ctx) => ctx.db.query("beeper_attachments").collect())).toEqual([]);
    });
  }
});
