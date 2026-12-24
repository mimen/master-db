import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const roots: string[] = [];
const installer = join(import.meta.dir, "install-mini-launchagents.sh");

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const describeMac = describe.skipIf(process.platform !== "darwin");

describeMac("Mini LaunchAgent installation", () => {
  test("renders stable server and Expo identities for the selected checkout", () => {
    const root = mkdtempSync(join(tmpdir(), "comma-launchagents-"));
    roots.push(root);
    const home = join(root, "home");
    const repo = join(home, "Programming/Repos/master-db");
    const install = join(root, "LaunchAgents");
    mkdirSync(join(repo, "apps/imsg"), { recursive: true });
    mkdirSync(install, { recursive: true });
    writeFileSync(join(install, "com.milad.imsg.plist"), "prior server plist");
    writeFileSync(join(install, "com.milad.imsg-expo.plist"), "prior expo plist");

    const result = Bun.spawnSync({
      cmd: ["/bin/bash", installer, "--repo", repo, "--home", home, "--install-dir", install, "--no-load"],
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);

    const server = readFileSync(join(install, "com.milad.imsg.plist"), "utf8");
    const expo = readFileSync(join(install, "com.milad.imsg-expo.plist"), "utf8");
    expect(server).toContain("exec -a comma:server");
    expect(server).toContain(`${repo}/apps/imsg`);
    expect(expo).toContain("exec -a comma:expo");
    expect(expo).toContain("node_modules/expo/bin/cli start --port 8081");
    expect(expo).toContain(`export EXPO_TOKEN="$(cat ${home}/.config/comma/expo-token)"`);
    expect(expo).toContain('EXPO_PUBLIC_IMSG_WEB_SHA="$(git rev-parse HEAD)"');
    expect(server).not.toContain("__REPO_DIR__");
    expect(expo).not.toContain("__HOME__");
    const ai = readFileSync(join(install, "com.milad.imsg-ai.plist"), "utf8");
    expect(ai).toContain("exec -a comma:ai");
    expect(ai).toContain("server/ai/main.ts");
    expect(ai).toContain(`<string>${repo}/apps/imsg</string>`);
    expect(ai).toContain(`${home}/Library/Logs/comma-ai.log`);
    expect(ai).not.toMatch(/__(HOME|REPO_DIR)__/);
    const agent = readFileSync(join(install, "com.milad.imsg-agent.plist"), "utf8");
    expect(agent).toContain("exec -a comma:agent");
    expect(agent).toContain("server/agent/main.ts");
    expect(agent).toContain(`<string>${repo}/apps/imsg</string>`);
    expect(agent).not.toMatch(/__(HOME|REPO_DIR)__/);
    const today = readFileSync(join(install, "com.milad.imsg-today.plist"), "utf8");
    expect(today).toContain(`<string>${home}/Programming/Repos/hub/bin/run</string>`);
    expect(today).toContain("<string>mini.launchd.com.milad.imsg-today</string>");
    expect(today).toContain("<string>--timeout</string>\n    <string>1200</string>");
    expect(today).toContain(`cd ${repo}/apps/imsg &amp;&amp; exec -a comma:today ${home}/.bun/bin/bun server/today/trigger.ts`);
    expect(today).toContain("<key>Hour</key><integer>7</integer><key>Minute</key><integer>0</integer>");
    expect(today).not.toContain("KeepAlive");
    expect(today).not.toContain("RunAtLoad");
    expect(today).not.toMatch(/__(HOME|REPO_DIR)__/);
    const backup = join(home, "Library/Application Support/imsg-deploy/launchagents");
    expect(readFileSync(join(backup, "com.milad.imsg.previous.plist"), "utf8")).toBe("prior server plist");
    expect(readFileSync(join(backup, "com.milad.imsg-expo.previous.plist"), "utf8")).toBe("prior expo plist");
  });

  test("rejects a worktree as the production service checkout", () => {
    const root = mkdtempSync(join(tmpdir(), "comma-launchagents-worktree-"));
    roots.push(root);
    const home = join(root, "home");
    const worktree = join(root, "worktree");
    mkdirSync(join(worktree, "apps/imsg"), { recursive: true });
    const result = Bun.spawnSync({
      cmd: ["/bin/bash", installer, "--repo", worktree, "--home", home, "--install-dir", join(root, "LaunchAgents"), "--no-load"],
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("require canonical repo");
  });
});
