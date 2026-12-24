import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface IosBuild {
  readonly id: string;
  readonly status: string;
  readonly fingerprint?: { readonly hash: string } | null;
  readonly expirationDate?: string | null;
}

export type IosReleasePlan =
  | { readonly kind: "publish"; readonly buildId: string; readonly expiresAt: string | null }
  | { readonly kind: "publish-expired"; readonly buildId: string; readonly expiredAt: string }
  | { readonly kind: "wait"; readonly buildId: string }
  | { readonly kind: "build" };

const IN_FLIGHT = new Set(["NEW", "IN_QUEUE", "IN_PROGRESS", "PENDING"]);

export function isIosBuildExpired(build: Pick<IosBuild, "expirationDate">, nowMs = Date.now()): boolean {
  if (!build.expirationDate) return false;
  const parsed = Date.parse(build.expirationDate);
  return Number.isFinite(parsed) && parsed <= nowMs;
}

/**
 * An OTA reaches only installs whose native runtime matches, so it publishes when a finished
 * build carries this fingerprint. Expired finished builds are flagged and withheld from
 * `ios-release.json` so a dead EAS install link is never offered as a valid install.
 */
export function planIosRelease(
  fingerprint: string,
  builds: readonly IosBuild[],
  nowMs = Date.now(),
): IosReleasePlan {
  const matching = builds.filter((build) => build.fingerprint?.hash === fingerprint);
  const activeFinished = matching.find((build) => build.status === "FINISHED" && !isIosBuildExpired(build, nowMs));
  if (activeFinished) {
    return { kind: "publish", buildId: activeFinished.id, expiresAt: activeFinished.expirationDate ?? null };
  }
  const inFlight = matching.find((build) => IN_FLIGHT.has(build.status));
  if (inFlight) return { kind: "wait", buildId: inFlight.id };
  const expiredFinished = matching.find((build) => build.status === "FINISHED" && isIosBuildExpired(build, nowMs));
  if (expiredFinished?.expirationDate) {
    return { kind: "publish-expired", buildId: expiredFinished.id, expiredAt: expiredFinished.expirationDate };
  }
  return { kind: "build" };
}

const PROFILE = "production";
const BUILDS_URL = "https://expo.dev/accounts/mimen1994/projects/imsg/builds";

function iosReleaseManifestPath(): string {
  const dir = process.env.IMSG_DEPLOY_STATE_DIR ?? join(homedir(), "Library/Application Support/imsg-deploy");
  return join(dir, "ios-release.json");
}

/** The phone compares its runtime against this to offer the build's install page. */
function recordIosBuild(runtime: string, buildId: string, expiresAt: string | null = null): void {
  const path = iosReleaseManifestPath();
  const payload = expiresAt
    ? { runtime, buildUrl: `${BUILDS_URL}/${buildId}`, expiresAt }
    : { runtime, buildUrl: `${BUILDS_URL}/${buildId}` };
  writeFileSync(`${path}.tmp`, JSON.stringify(payload));
  renameSync(`${path}.tmp`, path);
}

function clearIosBuild(): void {
  rmSync(iosReleaseManifestPath(), { force: true });
}

function eas(args: readonly string[], env: Record<string, string>): string {
  const result = Bun.spawnSync(["bunx", "eas-cli", ...args, "--non-interactive"], {
    cwd: join(import.meta.dir, "../client"),
    env: { ...process.env, ...env },
  });
  if (result.exitCode !== 0) {
    throw new Error(`eas ${args[0]} failed: ${result.stderr.toString().trim()}\n${result.stdout.toString().trim()}`);
  }
  return result.stdout.toString().trim();
}

function main(sourceSha: string): void {
  const token = process.env.EXPO_TOKEN ?? readFileSync(join(homedir(), ".config/comma/expo-token"), "utf8").trim();
  const easJson = JSON.parse(readFileSync(join(import.meta.dir, "../client/eas.json"), "utf8")) as {
    build: Record<string, { env: Record<string, string> }>;
  };
  const env = {
    ...easJson.build[PROFILE]?.env,
    EXPO_TOKEN: token,
    EXPO_PUBLIC_IMSG_RELEASE_BRANCH: "",
    EXPO_PUBLIC_IMSG_WEB_SHA: sourceSha,
  };
  const { hash } = JSON.parse(
    eas(["fingerprint:generate", "--build-profile", PROFILE, "--platform", "ios", "--json"], env),
  ) as { hash: string };
  const builds = JSON.parse(
    eas(["build:list", "--platform", "ios", "--build-profile", PROFILE, "--limit", "10", "--json"], env),
  ) as IosBuild[];
  const plan = planIosRelease(hash, builds);

  if (plan.kind === "publish") {
    recordIosBuild(hash, plan.buildId, plan.expiresAt);
    // eas update exports to client/dist by default, which is the live web release the Mini serves.
    eas(["update", "--channel", PROFILE, "--environment", PROFILE, "--platform", "ios", "--input-dir", "dist-ios-update", "--message", sourceSha.slice(0, 7)], env);
    console.log(`iOS OTA published for ${sourceSha.slice(0, 7)} on runtime ${hash.slice(0, 12)}`);
    return;
  }
  if (plan.kind === "publish-expired") {
    clearIosBuild();
    eas(["update", "--channel", PROFILE, "--environment", PROFILE, "--platform", "ios", "--input-dir", "dist-ios-update", "--message", sourceSha.slice(0, 7)], env);
    console.warn(
      `iOS build ${plan.buildId} for runtime ${hash.slice(0, 12)} expired at ${plan.expiredAt}; OTA published, install link withheld`,
    );
    return;
  }
  if (plan.kind === "wait") {
    recordIosBuild(hash, plan.buildId);
    console.log(`iOS build ${plan.buildId} for runtime ${hash.slice(0, 12)} is still running; the next deploy publishes OTA`);
    return;
  }
  const started = JSON.parse(
    eas(["build", "--platform", "ios", "--profile", PROFILE, "--no-wait", "--json"], env),
  ) as { id: string }[];
  const buildId = started[0]?.id;
  if (!buildId) throw new Error("eas build returned no build id");
  recordIosBuild(hash, buildId);
  console.log(`Native runtime changed. Install the new iOS build when it finishes: ${BUILDS_URL}/${buildId}`);
}

if (import.meta.main) {
  const sha = process.argv[2] ?? "";
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("usage: publish-ios-update.ts <full source sha>");
  main(sha);
}
