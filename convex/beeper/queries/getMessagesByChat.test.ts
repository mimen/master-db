import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);

describe("getMessagesByChat (REAP-35 stage 1)", () => {
  test("rejects with retiredByReap35", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.query(internal.beeper.queries.getMessagesByChat.getMessagesByChat, {
        chat_id: "!room:beeper.local",
        paginationOpts: { numItems: 2, cursor: null },
      }),
    ).rejects.toThrow("retiredByReap35: beeper/queries/getMessagesByChat:getMessagesByChat");
  });
});
