# Hill: Bug-history property tests and mutation kill rate

- **Outcome.** Historical production bug classes in the Comma bridge (`apps/imsg/server/bridge/`) and Identity (`convex/identity/`) cannot silently regress, and implicit state-machine and data-integrity invariants are proven by shrinking property tests or surfaced as minimal `[BUG]` PRs. Measured at checkpoints by (a) encoded historical fix-commit coverage with revert-failure proofs, and (b) mutation-kill rate across the five core state-machine files.
- **Metric.** Two coupled deterministic metrics, higher is better:
  1. **Bug-history property coverage**: count of live historical fix/guard commits in `apps/imsg/server/bridge/` and `convex/identity/` encoded as shrinking `fast-check` property tests proven to fail when each fix is reverted (repo-wide context: 346 `^fix` subject / 360 `--grep="^fix"` commits in the last 180 days as of 2026-12-11).
  2. **Mutation-kill rate (%)**: `(killed + timeout) / total * 100` across `apps/imsg/server/bridge/outbox.ts`, `apps/imsg/server/bridge/reconcile.ts`, `apps/imsg/server/bridge/retry.ts`, `apps/imsg/server/bridge/unread.ts`, and `convex/identity/canonicalReconciliation.ts`.
- **Shape.** Sweep. One ledger row per historical bug or invariant cluster in `docs/hillclimb/property-tests/decisions.tsv`, delivered in small module-grouped `[PROP]` PRs, with any live bugs on `main` isolated into standalone `[BUG]` PRs.
- **Harness.** `bun scripts/hillclimb/property-tests/mutate.ts`, version 1 at the commit that adds this file. TypeScript Compiler API AST mutator plus SQL predicate mutator for `UNREAD_SQL` and `chat.db` queries. Runs fast per-module tests with `--bail=1` first, then the full module test suite (`apps/imsg/server/bridge/` under `bun test` or `convex/identity/` under `vitest run`) for any fast-stage survivor. Prints per-file `total`, `killed`, `timeout`, `survived`, `killRate%`, then `errors=<n> work=<total>`, then overall kill rate on the last line. Exits non-zero if baseline tests fail (`errors > 0`).
- **Case.** Unmodified `origin/main` at `6a501586` (before adding any property tests or `fast-check`).
- **Baseline.** At `6a501586` (`errors=0`, `work=431`):
  - Historical fix commits with property tests: **0**.
  - Mutation-kill rate: **68.68%** (296/431 killed+timeout; 283 killed, 13 timeout, 135 survived).

  | Target file | Total mutants | Killed | Timeout | Survived | Baseline kill rate |
  |---|---:|---:|---:|---:|---:|
  | `apps/imsg/server/bridge/outbox.ts` | 89 | 53 | 6 | 30 | 66.29% |
  | `apps/imsg/server/bridge/reconcile.ts` | 96 | 46 | 5 | 45 | 53.13% |
  | `apps/imsg/server/bridge/retry.ts` | 37 | 15 | 2 | 20 | 45.95% |
  | `apps/imsg/server/bridge/unread.ts` | 41 | 31 | 0 | 10 | 75.61% |
  | `convex/identity/canonicalReconciliation.ts` | 168 | 138 | 0 | 30 | 82.14% |
  | **Total** | **431** | **283** | **13** | **135** | **68.68%** |

  **Noise floor.** Zero for bug-coverage count and deterministic test outcomes. Mutation timeouts on infinite loops are deterministic kills; non-loop tests have headroom well below the per-run timeout.
  **Headroom.** Up to ~94-98% kill rate (a small residual of semantically equivalent JS mutants such as `if (this.timer) clearTimeout(this.timer)` -> `if (true) clearTimeout(null)` cannot be distinguished by observable behavior).
  **Smallest win kept.** One historical bug commit proven to fail on revert, or one non-equivalent mutant killed by a behavioral invariant test.
- **Guardrails.**
  - Zero production behavior changes inside `[PROP]` PRs.
  - Any live bug discovered on `main` goes into a separate `[BUG]` PR with failing test + minimal fix.
  - Never rename a stored or public field; never loosen a validator.
  - No production writes, no Convex deploy, no `--no-verify`, no `--admin`, no merging.
  - Zero `any` and zero lint/type suppressions (`scripts/type-escapes.test.ts` stays green).
- **Regression gate.** `bun run typecheck && bun run lint && bun run test`, green at baseline (`6a501586`).
- **Forbidden shortcuts.**
  - Never count a historical bug test without proving it fails when the fix is reverted.
  - Never modify `scripts/hillclimb/property-tests/mutate.ts` after baseline freeze to drop hard mutants without a `harness` row and a fresh baseline across all five files.
  - Never assert internal private field names or implementation details solely to kill a mutant when an observable behavioral property exists.
  - Never add an env flag or a `package.json` script for the harness.
  - Never hide a production fix inside a `[PROP]` PR.
- **Stop.** Every live behavioral historical fix commit in `apps/imsg/server/bridge/` and `convex/identity/` has an encoded shrinking property test proven on revert, every core invariant class (ordering, idempotence, commutativity, non-negativity, fencing, drift guards) is tested, every discovered live bug has a standalone `[BUG]` PR, and all non-equivalent mutants across the five mutation targets are killed or explicitly documented as equivalent.

## Post-sweep checkpoint

At `prop/07-identity-mutations-queries-key` (`errors=0`, `work=431`):
- Historical bug-history property checks proven on revert: **36 checks across 33 unique commits** (100% of live behavioral fixes in `apps/imsg/server/bridge/` and `convex/identity/`; 1 superseded commit covered by its replacement, 2 retired/moved commits, and 2 type-only commits accounted for).
- Overall mutation-kill rate: **95.13%** (410/431 killed+timeout; 396 killed, 14 timeout, 21 verified equivalent survivors), **+26.45pp** over baseline.

| Target file | Baseline | Post-sweep | Delta | Survivors |
|---|---:|---:|---:|---:|
| `apps/imsg/server/bridge/outbox.ts` | 66.29% (59/89) | 97.75% (87/89) | +31.46pp | 2 (equivalent) |
| `apps/imsg/server/bridge/reconcile.ts` | 53.13% (51/96) | 97.92% (94/96) | +44.79pp | 2 (equivalent) |
| `apps/imsg/server/bridge/retry.ts` | 45.95% (17/37) | 94.59% (35/37) | +48.64pp | 2 (equivalent) |
| `apps/imsg/server/bridge/unread.ts` | 75.61% (31/41) | 100.00% (41/41) | +24.39pp | 0 |
| `convex/identity/canonicalReconciliation.ts` | 82.14% (138/168) | 91.07% (153/168) | +8.93pp | 15 (equivalent) |
| **Total** | **68.68% (296/431)** | **95.13% (410/431)** | **+26.45pp** | **21** |
