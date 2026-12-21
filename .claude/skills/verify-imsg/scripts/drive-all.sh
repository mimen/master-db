#!/usr/bin/env bash
# Run every drive in drives/ (or the ones named) in parallel, one isolated fixture server per worker.
# Usage: drive-all.sh [drive-name...]      needs a bundle from launch.sh or `bun run fixture:build`
#   Finds drives a UI change left behind. Evidence lands in <state dir>/evidence/all/.
set -euo pipefail

. "$(dirname "$0")/state.sh"
drives="$repo/.claude/skills/verify-imsg/drives"
imsg="$repo/apps/imsg"
[[ -d "$imsg/e2e/fixture/dist" ]] || { echo "verify-imsg: no fixture bundle; run launch.sh first" >&2; exit 1; }
[[ $# -gt 0 ]] || set -- $(cd "$drives" && ls *.ts | sed 's/\.ts$//')

evidence="$state/evidence/all"
rm -rf "$evidence" && mkdir -p "$evidence"
config="$imsg/e2e/verify-imsg-all.playwright.config.ts"
trap 'rm -f "$imsg"/e2e/fixture/verify-imsg-all-*.playwright.ts "$config"' EXIT
for name in "$@"; do cp "$drives/$name.ts" "$imsg/e2e/fixture/verify-imsg-all-$name.playwright.ts"; done
# A stale locator fails in seconds and names itself, instead of running out the whole test.
cat >"$config" <<'TS'
import { defineConfig } from "@playwright/test";
import base from "./fixture.playwright.config";
export default defineConfig({ ...base, use: { ...base.use, actionTimeout: 10_000 } });
TS

cd "$imsg"
VERIFY_IMSG_EVIDENCE="$evidence" IMSG_FIXTURE_PREBUILT=1 IMSG_FIXTURE_WORKERS="${WORKERS:-6}" IMSG_FIXTURE_PORT="${IMSG_FIXTURE_PORT:-8410}" \
  bunx playwright test --config "$config" --project=fixture --output "$evidence/playwright" verify-imsg-all-
