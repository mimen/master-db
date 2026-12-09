import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { api } from "../../_generated/api";
import { ALLOWED_EMAIL } from "../../_lib/authed";
import schema from "../../schema";
import { normalizeModules } from "../../test-utils.vitest";

const modules = normalizeModules(import.meta.glob("../../**/*.*s"), import.meta.url);

test("each queue type reaches its query, and an empty queue reports no tasks", async () => {
  const t = convexTest(schema, modules).withIdentity({ email: ALLOWED_EMAIL });
  for (const queueOptions of [{}, { context: "work" as const, timeframe: "today" as const }]) {
    for (const queueType of ["priority", "focused"] as const) {
      const result = await t.action(api.todoist.actions.startQueueSession.startQueueSession, { queueType, queueOptions });
      expect(result).toMatchObject({ success: false, queueState: null });
    }
  }
  const result = await t.action(api.todoist.actions.startQueueSession.startQueueSession, {
    queueType: "context",
    queueOptions: { context_type: "calls" },
  });
  expect(result).toMatchObject({ success: false, queueState: null });
});

test("a context queue without a context_type is rejected", async () => {
  const t = convexTest(schema, modules).withIdentity({ email: ALLOWED_EMAIL });
  await expect(t.action(api.todoist.actions.startQueueSession.startQueueSession, { queueType: "context" })).rejects.toThrow(
    "context_type",
  );
});
