import { describe, expect, test } from "vitest";

import { jsonResponse } from "./http";

describe("jsonResponse", () => {
  test("serializes body as JSON with default 200 status", async () => {
    const res = jsonResponse({ ok: true });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json");
    expect(await res.json()).toEqual({ ok: true });
  });

  test("honors an explicit HTTP status code", async () => {
    const res = jsonResponse({ ok: false, error: "unauthorized" }, 401);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: "unauthorized" });
  });
});
