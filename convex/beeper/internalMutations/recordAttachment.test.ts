import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../../_generated/api";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);

describe("recordAttachment (REAP-35 stage 1)", () => {
  test("rejects with retiredByReap35 without writing to beeper_attachments", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(internal.beeper.internalMutations.recordAttachment.recordAttachment, {
        mxc_id: "mxc://local.beeper.com/abc",
        convex_storage_id: "kg_new",
        network: "WhatsApp",
        mime_type: "image/jpeg",
        file_size: 12345,
      }),
    ).rejects.toThrow("retiredByReap35: beeper/internalMutations/recordAttachment:recordAttachment");

    expect(await t.run((ctx) => ctx.db.query("beeper_attachments").collect())).toEqual([]);
  });
});
