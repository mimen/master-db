# Hill: Comma wire bytes

- **Outcome.** Total bytes the Comma web client (`apps/imsg`) downloads on a cold visit and reconnect: first-visit JavaScript (brotli, `apps/imsg/scripts/bundle-size.ratchet.ts`), static web assets (JS chunks, fonts, CSS, HTML, images), and cold-load Convex WebSocket payloads (`apps/imsg/e2e/bench/queries.ts` / `bytes.ts`, against the 318-conversation fixture with `FIXTURE_BACKLOG=300`).
- **Metric.** Two coupled targets, each **at least 50% lower** than baseline at `6a501586`, tracked alongside total cold-load wire bytes (lower is better, in bytes):
  - `firstVisitJs.br`: first-visit JS brotli bytes (`<script src>` in `index.html`, matching `bundle-size.ratchet.ts`), baseline **483,164 B** (ceiling 487,500 B), target **<= 241,582 B**. Also verified on production non-fixture export (`build:web`, baseline **480,445 B** entry + **18,570 B** common + **1,382 B** runtime = **500,397 B** brotli).
  - `convexCold.raw`: cold-load Convex-WS-equivalent raw JSON payload bytes across all cold-load subscriptions against the 318-conversation fixture, baseline **288,402 B** (14,291 B br4), target **<= 144,201 B**.
  - `staticCold.wire`: total static HTTP wire bytes (JS chunks + fonts + CSS + HTML + images) over the first 5 s of a desktop cold load (1440x900), baseline **914,898 B**.
  - `totalCold.wire`: `staticCold.wire + convexCold.raw`, baseline **1,203,300 B**.
- **Shape.** Sweep then Climb. Each independent wire contributor (runtime deps, router, fonts, lazy preloads, Convex row projection, hidden-UI subscriptions) lands as its own small vertical `[NBR]` PR, lowering `CEILING_BYTES` in `bundle-size.ratchet.ts` as JS drops.
- **Harness.** `cd apps/imsg && bun e2e/bench/bytes.ts --port <port> --seconds 5 --metric <key>`, version 1 at the commit that adds this file. Runs against `FIXTURE_BACKLOG=300` (318 conversations) on a fresh Chromium context for desktop (1440x900), thread open (Alex Rivera), warm reload (reconnect), and phone (390x844). Prints JSON scoreboard lines, a summary with `errors` (must be 0) and `work` (must be 4), then `--metric` alone on the last line for `ab.py`. Deduplicates the fixture's `usePaginatedQuery` HTTP polls by `(queryName, nonPaginationArgs, cursor)` taking max `numItems`, so reported Convex bytes equal what real Convex WebSocket sends over disjoint cursor pages.
- **Case.** Fixture web export (`bun run fixture:build`, precompressed `.br`/`.gz`, `IMSG_VISUAL_FIXTURE=1`) served by `e2e/fixture/start.ts` with `FIXTURE_BACKLOG=300` (318 conversations), measured on empty cache (`1440x900` desktop and `390x844` phone), warm cache reload, and thread open. Production non-fixture web export is cross-checked at checkpoints.
- **Baseline.** At `6a501586` (harness v1):

  | Wire path | Baseline (bytes) | Notes |
  |---|---:|---|
  | `firstVisitJs.br` (ratchet) | 483,164 | `entry` 463,327 + `__common` 18,455 + `runtime` 1,382 (ceiling 487,500) |
  | `staticBoot.wire` (desktop) | 763,622 | `js` 534,648 + `font` 226,878 + `html` 1,393 + `css` 553 + `status` 150 |
  | `staticCold.wire` (desktop, 5s) | 914,898 | `js` 685,924 (20 chunks) + `font` 226,878 (`Ionicons.ttf` 185,475, `BricolageGrotesque` 41,403) + `html` 1,393 + `css` 553 + `status` 150 |
  | `convexCold.raw` (desktop, 318 chats) | 288,402 | `listConversations` 280,098 + `today:get` 3,002 + `listEmailThreads` 2,531 + `listAgentChats` 2,310 + `listScheduled` 263 + `listAccounts` 114 + `aiStatus` 80 + `listDrafts` 2 + `talkItems:listOpen` 2 |
  | `convexCold.br` (br quality 4) | 14,291 | Compressed equivalent of the 9 cold-load queries |
  | `totalCold.wire` (desktop) | 1,203,300 | `staticCold.wire + convexCold.raw` |
  | `phoneStatic.wire` (390x844) | 828,861 | `js` 599,887 (10 chunks) + `font` 226,878 + `html` 1,393 + `css` 553 + `status` 150 |
  | `phoneConvex.raw` (390x844) | 288,402 | Same 9 cold-load queries |
  | `threadOpen.raw` (Alex Rivera) | 1,315 | `listMessages` initial page (2 seeded messages) |
  | `reconnect.wire` (warm reload) | 289,945 | `static` 1,543 (`index.html` + `status`) + `convex` 288,402 |

- **Noise floor.** Exact zero (`±0` bytes, `ci95=[+0, +0]`, `errors=0`) across same-build A/B runs (`ab.py -n 3 --warmup 0`) on `totalCold.wire` and `convexCold.raw`. Smallest win kept: 1,000 B brotli on JS/static or 1,000 B raw on Convex (with a clear mechanism).
- **Guardrails.**
  - `comma-speed` (`cd apps/imsg && bun e2e/bench/speed.ts`, `FIXTURE_BACKLOG=300`) does not regress past its noise floor (`total.ms` ±200 ms, `scroll.shifts` <= 2).
  - Visual and functional parity across desktop and phone web; zero feature drops.
  - Native iOS/Android code paths remain intact (`tsc --noEmit` green).
- **Regression gate.** Root `bun run typecheck && bun run lint && bun run test`, `apps/imsg/scripts/bundle-size.ratchet.ts`, and the full fixture Playwright suite (`bun run fixture:build && IMSG_FIXTURE_PREBUILT=1 bunx playwright test --config e2e/fixture.playwright.config.ts`) run in a fresh worktree on each PR head.
- **Forbidden shortcuts.**
  - Never rename a stored or public field, never loosen a validator, never leave a reader that accepts two forms.
  - Never add a `package.json` script or an env flag.
  - Never write to production or deploy Convex.
  - Never special-case fixture data or selectors in runtime code.
  - Never move entry code into an eagerly preloaded chunk and claim a cold-load win without checking `staticCold.wire` and `comma-speed`.
  - Never drop a feature, icon, animation fidelity, or data the UI visibly renders.
- **Stop.** Both `firstVisitJs.br` (<= 241,582 B) and `convexCold.raw` (<= 144,201 B) reduced by at least 50%, `totalCold.wire` reduced by at least 50%, and at least 6 attempts logged in `decisions.tsv`, with all remaining ideas documented in the final report.
