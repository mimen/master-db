#!/usr/bin/env bash
# One command from a fresh clone or worktree to passing `bun run typecheck`, `lint` and `test`.
# Each package below has its own bun.lock, so a root `bun install` alone leaves the rest missing.
set -euo pipefail
cd "$(dirname "$0")/.."
for dir in . app engine apps/imsg apps/imsg/client apps/imsg/desktop; do
  echo "bun install: $dir"
  bun install --frozen-lockfile --cwd "$dir"
done
bash scripts/ci-convex-generated.sh
