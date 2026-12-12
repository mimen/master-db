export interface FixtureRunnerConfig {
  readonly basePort: number;
  readonly reuseServer: boolean;
  readonly prebuilt: boolean;
  readonly workers: number;
}

function parsePositiveInteger(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${name} must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  return parsed;
}

export function readFixtureRunnerConfig(env: NodeJS.ProcessEnv = process.env): FixtureRunnerConfig {
  const basePort = parsePositiveInteger("IMSG_FIXTURE_PORT", env.IMSG_FIXTURE_PORT, 8399);
  if (basePort > 65535) {
    throw new Error(`IMSG_FIXTURE_PORT must be <= 65535, got ${basePort}`);
  }
  const reuseServer = env.IMSG_FIXTURE_REUSE === "1";
  const prebuilt = env.IMSG_FIXTURE_PREBUILT === "1";
  const requestedWorkers = parsePositiveInteger("IMSG_FIXTURE_WORKERS", env.IMSG_FIXTURE_WORKERS, 1);
  const workers = reuseServer ? 1 : requestedWorkers;
  if (workers > 1 && !prebuilt) {
    throw new Error(
      "IMSG_FIXTURE_WORKERS > 1 requires a prebuilt fixture bundle. Run `bun run fixture:build` and set IMSG_FIXTURE_PREBUILT=1.",
    );
  }
  if (basePort + workers - 1 > 65535) {
    throw new Error(`IMSG_FIXTURE_PORT=${basePort} with IMSG_FIXTURE_WORKERS=${workers} exceeds port 65535`);
  }
  return { basePort, reuseServer, prebuilt, workers };
}
