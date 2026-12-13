import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { internal } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);
const chat_id = "!room:beeper.local";

test("upsertChat and upsertMessages reject with retiredByReap35 without mutating beeper_chats", async () => {
  const t = convexTest(schema, modules);
  await expect(
    t.mutation(internal.beeper.internalMutations.upsertChat.upsertChat, {
      chat: { account_id: "whatsapp", network: "whatsapp", chat_id, type: "single", participants: [] },
    }),
  ).rejects.toThrow("retiredByReap35: beeper/internalMutations/upsertChat:upsertChat");

  await expect(
    t.mutation(internal.beeper.internalMutations.upsertMessages.upsertMessages, {
      chat_id,
      messages: [
        {
          account_id: "whatsapp",
          network: "whatsapp",
          chat_id,
          message_id: "m1",
          timestamp: "2026-01-01T00:00:00Z",
          text: "hi",
        },
      ],
    }),
  ).rejects.toThrow("retiredByReap35: beeper/internalMutations/upsertMessages:upsertMessages");

  expect(await t.run((ctx) => ctx.db.query("beeper_chats").collect())).toEqual([]);
});
