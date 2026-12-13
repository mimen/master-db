import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);

describe("upsertMessages (REAP-35 stage 1)", () => {
  test("rejects with retiredByReap35 without writing to beeper_messages", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(internal.beeper.internalMutations.upsertMessages.upsertMessages, {
        chat_id: "!room:beeper.local",
        messages: [
          {
            account_id: "whatsapp",
            network: "whatsapp",
            chat_id: "!room:beeper.local",
            message_id: "m1",
            text: "hi",
          },
        ],
      }),
    ).rejects.toThrow("retiredByReap35: beeper/internalMutations/upsertMessages:upsertMessages");

    expect(await t.run((ctx) => ctx.db.query("beeper_messages").collect())).toEqual([]);
  });
});
