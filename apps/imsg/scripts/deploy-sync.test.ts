import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const workflow = readFileSync(join(import.meta.dir, "../../../.github/workflows/deploy-imsg.yml"), "utf8");
/** The workflow's first step, as the runner gets it. */
const sync = workflow.split("- name: Sync exact main and deploy\n        run: |\n")[1]!.split("\n\n      - name:")[0]!.replace(/^ {10}/gm, "");
const realGit = Bun.which("git")!;

function sh(cwd: string, script: string, env: Record<string, string> = {}) {
  const result = Bun.spawnSync({ cmd: ["/bin/bash", "-ec", script], cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  return { status: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

/** Runs the step on a checkout one commit behind, while the first `lost` fetches lose to another program's. */
function deploy(lost: number) {
  const home = mkdtempSync(join(tmpdir(), "comma-deploy-sync-"));
  roots.push(home);
  const setup = sh(home, `
    export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
    git init -q -b main work && mkdir -p work/apps/imsg/scripts Programming/Repos
    echo 'echo "deployed $(git -C "$HOME/Programming/Repos/master-db" log -1 --format=%s)"' > work/apps/imsg/scripts/deploy.sh
    git -C work add . && git -C work commit -qm one && git clone -q --bare work origin.git
    git clone -q origin.git Programming/Repos/master-db
    git -C work commit -q --allow-empty -m two && git -C work push -q ../origin.git main`);
  expect(setup.status, setup.err).toBe(0);
  mkdirSync(join(home, "bin"));
  writeFileSync(join(home, "bin/git"), `#!/bin/bash
if [[ " $* " == *" fetch "* ]] && [ "$(cat "$HOME/lost" 2>/dev/null || echo 0)" -lt ${lost} ]; then
  echo $(( $(cat "$HOME/lost" 2>/dev/null || echo 0) + 1 )) > "$HOME/lost"
  echo "error: cannot lock ref 'refs/remotes/origin/main'" >&2
  exit 1
fi
exec ${realGit} "$@"
`);
  chmodSync(join(home, "bin/git"), 0o755);
  return sh(home, sync, { HOME: home, PATH: `${join(home, "bin")}:${process.env.PATH ?? ""}` });
}

describe("the deploy's sync step", () => {
  test("deploys the newest main, also when another program's fetch wins the race", () => {
    for (const lost of [0, 1, 2]) {
      const result = deploy(lost);
      expect([result.status, result.out.trim().split("\n").at(-1)], result.err).toEqual([0, "deployed two"]);
    }
  }, 30_000);

  test("fails without deploying when main can't be fetched", () => {
    const result = deploy(9);
    expect(result.status).not.toBe(0);
    expect(result.out).not.toContain("deployed");
  }, 30_000);
});
