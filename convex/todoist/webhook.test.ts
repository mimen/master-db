import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);

describe("todoist webhook delivery (REAP-22 stage 1)", () => {
  test("POST /todoist/webhook returns 410 Gone without writing to the database", async () => {
    const t = convexTest(schema, modules);

    const res = await t.fetch("/todoist/webhook", {
      method: "POST",
      headers: {
        "X-Todoist-Hmac-SHA256": "ignored",
        "X-Todoist-Delivery-ID": "d1",
      },
      body: JSON.stringify({ event_name: "label:updated" }),
    });

    expect(res.status).toBe(410);
    expect(await res.text()).toContain("retiredByReap22");
    expect(await t.run((ctx) => ctx.db.query("todoist_webhook_events").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("todoist_labels").collect())).toEqual([]);
  });

  test("POST /todoist/webhook returns 410 Gone even without signature headers", async () => {
    const t = convexTest(schema, modules);

    const res = await t.fetch("/todoist/webhook", {
      method: "POST",
      body: "{}",
    });

    expect(res.status).toBe(410);
    expect(await res.text()).toContain("retiredByReap22");
  });
});
