import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { isLoopback, isReadFrame, requireLoopback } from "./read-only";

const benches = readdirSync(import.meta.dir).filter((file) => file.endsWith(".ts") && !file.startsWith("read-only"));

describe("benches can't write to the live app", () => {
  test("every bench that can be pointed at another address goes through the guard", () => {
    const canLeave = benches.filter((file) => {
      const source = readFileSync(join(import.meta.dir, file), "utf8");
      return /productionUrl|"url"|url = Bun\.argv/.test(source);
    });
    // The check below means nothing if this pattern stops matching.
    expect(canLeave).toEqual(expect.arrayContaining(["load.ts", "trace-open.ts", "queries.ts", "duplicates.ts", "shift.ts"]));
    for (const file of canLeave) {
      const source = readFileSync(join(import.meta.dir, file), "utf8");
      // Playwright asks only the newest matching route, so a second one would hide the guard's.
      const guarded = /readOnlyContext\(/.test(source) && !/browser\.new(Context|Page)\(|\.routeWebSocket\(/.test(source);
      expect({ file, ok: guarded || /requireLoopback\b/.test(source.replace(/^import .*$/gm, "")) }).toEqual({ file, ok: true });
    }
  });

  test("only frames that read are let through", () => {
    for (const type of ["Connect", "Authenticate", "ModifyQuerySet", "Event"]) expect(isReadFrame(JSON.stringify({ type }))).toBe(true);
    for (const frame of [JSON.stringify({ type: "Mutation" }), JSON.stringify({ type: "Action" }), JSON.stringify({}), "null", "not json"]) {
      expect(isReadFrame(frame)).toBe(false);
    }
  });

  test("a bench that writes refuses any address but this Mac's", () => {
    expect(isLoopback("http://127.0.0.1:8399/")).toBe(true);
    expect(requireLoopback("http://localhost:8399")).toBe("http://localhost:8399");
    expect(() => requireLoopback("https://mini.example.ts.net:8447")).toThrow();
  });
});
