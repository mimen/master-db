import { describe, expect, test } from "bun:test";
import { readFixtureRunnerConfig } from "./fixture-workers";

describe("readFixtureRunnerConfig", () => {
  test("uses defaults when env vars are unset", () => {
    expect(readFixtureRunnerConfig({})).toEqual({
      basePort: 8399,
      reuseServer: false,
      prebuilt: false,
      workers: 1,
    });
  });

  test("allows multiple workers when IMSG_FIXTURE_PREBUILT=1", () => {
    expect(readFixtureRunnerConfig({
      IMSG_FIXTURE_PORT: "8500",
      IMSG_FIXTURE_WORKERS: "3",
      IMSG_FIXTURE_PREBUILT: "1",
    })).toEqual({
      basePort: 8500,
      reuseServer: false,
      prebuilt: true,
      workers: 3,
    });
  });

  test("forces single worker when IMSG_FIXTURE_REUSE=1", () => {
    expect(readFixtureRunnerConfig({
      IMSG_FIXTURE_REUSE: "1",
      IMSG_FIXTURE_WORKERS: "4",
    })).toEqual({
      basePort: 8399,
      reuseServer: true,
      prebuilt: false,
      workers: 1,
    });
  });

  test("rejects multi-worker mode without IMSG_FIXTURE_PREBUILT=1", () => {
    expect(() => readFixtureRunnerConfig({ IMSG_FIXTURE_WORKERS: "2" })).toThrow(
      "IMSG_FIXTURE_WORKERS > 1 requires a prebuilt fixture bundle",
    );
  });

  test("rejects invalid IMSG_FIXTURE_WORKERS and IMSG_FIXTURE_PORT values", () => {
    for (const bad of ["0", "-1", "50%", "two", "1.5"]) {
      expect(() => readFixtureRunnerConfig({ IMSG_FIXTURE_WORKERS: bad, IMSG_FIXTURE_PREBUILT: "1" })).toThrow(
        "IMSG_FIXTURE_WORKERS must be a positive integer",
      );
    }
    expect(() => readFixtureRunnerConfig({ IMSG_FIXTURE_PORT: "70000" })).toThrow("<= 65535");
    expect(() => readFixtureRunnerConfig({
      IMSG_FIXTURE_PORT: "65535",
      IMSG_FIXTURE_WORKERS: "2",
      IMSG_FIXTURE_PREBUILT: "1",
    })).toThrow("exceeds port 65535");
  });
});
