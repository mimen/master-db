import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);

describe("upsertChat (REAP-35 stage 1)", () => {
  test("rejects with retiredByReap35 without writing to beeper_chats", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(internal.beeper.internalMutations.upsertChat.upsertChat, {
        chat: {
          account_id: "whatsapp",
          network: "WhatsApp",
          chat_id: "!room:beeper.local",
          type: "single",
          participants: [{ id: "@a:beeper.local" }],
        },
      }),
    ).rejects.toThrow("retiredByReap35: beeper/internalMutations/upsertChat:upsertChat");

    expect(await t.run((ctx) => ctx.db.query("beeper_chats").collect())).toEqual([]);
  });
});
