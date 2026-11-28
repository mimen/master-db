import { createHmac } from "node:crypto";

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { upsertLabel } from "./internalMutations/upsertLabel";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);
const SECRET = "webhook-test-secret";
const EARLIER = "2026-11-20T09:00:00.000000Z";
const LATER = "2026-11-20T09:05:00.000000Z";
const initiator = { id: "u1", email: "u1@example.com", full_name: "U One", image_id: null, is_premium: true };

beforeEach(() => {
  vi.stubEnv("TODOIST_WEBHOOK_SECRET", SECRET);
  vi.useFakeTimers(); // keeps the scheduled metadata extraction from running after the test
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function labelEvent(name: string, triggeredAt = EARLIER) {
  return {
    event_name: "label:updated",
    user_id: "u1",
    version: "10",
    triggered_at: triggeredAt,
    initiator,
    event_data: { id: "label-1", name, color: "blue", item_order: 1, is_deleted: false, is_favorite: false, order_key: "a0" },
  };
}

function projectEvent(name: string, triggeredAt: string) {
  return {
    event_name: "project:updated",
    user_id: "u1",
    version: "10",
    triggered_at: triggeredAt,
    initiator,
    event_data: { id: "project-1", name, color: "blue", child_order: 1, is_deleted: false, is_archived: false, updated_at: EARLIER, can_comment: true },
  };
}

function itemEvent(eventName: "item:completed" | "item:uncompleted", updatedAt: string) {
  return {
    event_name: eventName,
    user_id: "u1",
    version: "10",
    triggered_at: updatedAt,
    initiator,
    // completed_count and postponed_count are fields Todoist added after the validator was written.
    event_data: {
      id: "task-1", content: "Stretch", labels: ["routine"], checked: eventName === "item:completed",
      updated_at: updatedAt, completed_count: 0, postponed_count: 0, order_key: "a0",
    },
  };
}

function post(t: ReturnType<typeof convexTest>, body: object, deliveryId: string, secret = SECRET) {
  const raw = JSON.stringify(body);
  return t.fetch("/todoist/webhook", {
    method: "POST",
    headers: {
      "X-Todoist-Hmac-SHA256": createHmac("sha256", secret).update(raw).digest("base64"),
      "X-Todoist-Delivery-ID": deliveryId,
    },
    body: raw,
  });
}

const logs = (t: ReturnType<typeof convexTest>) =>
  t.run(async (ctx) => (await ctx.db.query("todoist_webhook_events").collect()).map((e) => [e.delivery_id, e.status]));

async function routineTask(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) => {
    const routineId = await ctx.db.insert("routines", {
      name: "Stretch", frequency: "Daily", duration: "15min", todoistLabels: [], priority: 1, defer: false,
      completionRateOverall: null, completionRateMonth: null, createdAt: 0, updatedAt: 0,
    });
    return ctx.db.insert("routineTasks", {
      routineId, todoistTaskId: "task-1", readyDate: 0, dueDate: Date.parse(LATER) + 86400000,
      status: "pending", createdAt: 0, updatedAt: 0,
    });
  });
}

describe("todoist webhook delivery", () => {
  test("a failed attempt answers 500 and logs the failure; its redelivery applies", async () => {
    const t = convexTest(schema, modules);
    vi.spyOn(upsertLabel as unknown as { _handler: () => Promise<unknown> }, "_handler")
      .mockRejectedValueOnce(new Error("Transient database failure"));

    expect((await post(t, labelEvent("Updated"), "d1")).status).toBe(500);
    expect(await t.run((ctx) => ctx.db.query("todoist_labels").collect())).toEqual([]);
    const [failed] = await t.run((ctx) => ctx.db.query("todoist_webhook_events").collect());
    expect(failed).toMatchObject({ status: "failed", error_message: "Transient database failure" });

    expect((await post(t, labelEvent("Updated"), "d1")).status).toBe(200);
    const labels = await t.run((ctx) => ctx.db.query("todoist_labels").collect());
    expect(labels.map((l) => l.name)).toEqual(["Updated"]);
    expect(await logs(t)).toEqual([["d1", "failed"], ["d1", "success"]]);
  });

  test("a successfully processed delivery is suppressed as a duplicate", async () => {
    const t = convexTest(schema, modules);
    expect((await post(t, labelEvent("Updated"), "d1")).status).toBe(200);
    await t.run(async (ctx) => {
      const label = await ctx.db.query("todoist_labels").first();
      await ctx.db.patch(label!._id, { name: "Renamed since" });
    });

    expect((await post(t, labelEvent("Updated"), "d1")).status).toBe(200);
    expect((await t.run((ctx) => ctx.db.query("todoist_labels").first()))?.name).toBe("Renamed since");
    expect(await logs(t)).toEqual([["d1", "success"]]);
  });

  test("an older label retry arriving after a newer event does not overwrite it", async () => {
    const t = convexTest(schema, modules);
    expect((await post(t, labelEvent("Newer", LATER), "d2")).status).toBe(200);
    expect((await post(t, labelEvent("Older", EARLIER), "d1")).status).toBe(200);
    expect((await t.run((ctx) => ctx.db.query("todoist_labels").collect())).map((l) => l.name)).toEqual(["Newer"]);
    expect(await logs(t)).toEqual([["d2", "success"], ["d1", "skipped"]]);
  });

  test("an older project retry arriving after a newer event does not overwrite it", async () => {
    const t = convexTest(schema, modules);
    expect((await post(t, projectEvent("Newer", LATER), "d2")).status).toBe(200);
    expect((await post(t, projectEvent("Older", EARLIER), "d1")).status).toBe(200);
    expect((await t.run((ctx) => ctx.db.query("todoist_projects").collect())).map((p) => p.name)).toEqual(["Newer"]);
    expect(await logs(t)).toEqual([["d2", "success"], ["d1", "skipped"]]);
  });

  test("an older task retry neither overwrites the task nor runs routine transitions", async () => {
    const t = convexTest(schema, modules);
    const routineTaskId = await routineTask(t);

    expect((await post(t, itemEvent("item:uncompleted", LATER), "d2")).status).toBe(200);
    expect((await post(t, itemEvent("item:completed", EARLIER), "d1")).status).toBe(200);

    const item = await t.run((ctx) => ctx.db.query("todoist_items").first());
    expect(item?.checked).toBe(false);
    expect((await t.run((ctx) => ctx.db.get(routineTaskId)))?.status).toBe("pending");
    expect(await logs(t)).toEqual([["d2", "success"], ["d1", "skipped"]]);
  });

  test("a task event completes its routine task at the event's time", async () => {
    const t = convexTest(schema, modules);
    const routineTaskId = await routineTask(t);

    expect((await post(t, itemEvent("item:completed", LATER), "d1")).status).toBe(200);
    expect(await t.run((ctx) => ctx.db.get(routineTaskId))).toMatchObject({
      status: "completed",
      completedDate: Date.parse(LATER),
    });
  });

  test("a bad signature is rejected and does not count as a handled delivery", async () => {
    const t = convexTest(schema, modules);
    expect((await post(t, labelEvent("Updated"), "d1", "wrong-secret")).status).toBe(401);
    expect((await post(t, labelEvent("Updated"), "d1")).status).toBe(200);
    expect((await t.run((ctx) => ctx.db.query("todoist_labels").collect())).map((l) => l.name)).toEqual(["Updated"]);
  });
});
