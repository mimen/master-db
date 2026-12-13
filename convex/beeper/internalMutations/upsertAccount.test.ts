import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);

describe("upsertAccount (REAP-35 stage 1)", () => {
  test("rejects with retiredByReap35 without writing to beeper_accounts", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(internal.beeper.internalMutations.upsertAccount.upsertAccount, {
        account: { account_id: "whatsapp", network: "WhatsApp" },
        mark_full_sync_started: true,
      }),
    ).rejects.toThrow("retiredByReap35: beeper/internalMutations/upsertAccount:upsertAccount");

    expect(await t.run((ctx) => ctx.db.query("beeper_accounts").collect())).toEqual([]);
  });
});
