import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const roots: string[] = [];
const installer = join(import.meta.dir, "install-laptop-launchagents.sh");

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Each job's arguments after installing into a scratch home, with or without a hub checkout in it. */
function install(hub: boolean): Record<string, string[]> {
  const home = mkdtempSync(join(tmpdir(), "comma-laptop-agents-"));
  roots.push(home);
  if (hub) {
    mkdirSync(join(home, "Programming/Repos/hub/bin"), { recursive: true });
    writeFileSync(join(home, "Programming/Repos/hub/bin/run"), "");
  }
  const { COMMA_DEPLOY_INSTALL_ROOT: _, ...env } = process.env;
  const result = Bun.spawnSync({ cmd: ["/bin/bash", installer, "--no-load"], env: { ...env, HOME: home }, stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return Object.fromEntries(["com.milad.comma-autoupdate", "com.milad.comma-branch-cleanup"].map((label) => {
    const read = Bun.spawnSync({ cmd: ["plutil", "-extract", "ProgramArguments", "json", "-o", "-", join(home, `Library/LaunchAgents/${label}.plist`)], stdout: "pipe" });
    return [label, (JSON.parse(read.stdout.toString()) as string[]).map((argument) => argument.replaceAll(home, "~"))];
  }));
}

describe.skipIf(process.platform !== "darwin")("laptop LaunchAgent installation", () => {
  test("jobs report their runs to the hub, and run plainly without one", () => {
    const wrapped = install(true);
    const plain = install(false);
    for (const [label, script] of [["com.milad.comma-autoupdate", "desktop-autoupdate.sh"], ["com.milad.comma-branch-cleanup", "laptop-branch-cleanup.sh"]] as const) {
      expect(plain[label]?.slice(0, 2)).toEqual(["/bin/zsh", "-c"]);
      expect(plain[label]?.[2]).toContain(script);
      expect(wrapped[label]).toEqual(["/bin/zsh", "~/Programming/Repos/hub/bin/run", `laptop.launchd.${label}`, "--", ...plain[label]!]);
    }
  });
});
