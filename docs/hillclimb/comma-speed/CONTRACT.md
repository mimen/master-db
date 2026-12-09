# Hill: Comma speed

- **Outcome.** How fast Comma feels across one session: startup, opening a large conversation, switching away and back, scrolling its history with no jumps, and opening Today and Mail. Measured on the fixture by `apps/imsg/e2e/bench/speed.ts`. Server-side documents read are the [convex-reads hill](../convex-reads/CONTRACT.md)'s metric, not this one.
- **Metric.** Per scenario: milliseconds from the input to the content on screen (`ms`), lower is better. Each scenario also prints its work: React commits and component renders, Convex queries first subscribed (`subs`), Convex calls and KB returned, and layout shifts not caused by input. Jumps are the `scroll.shifts` count. The single number on the last line is `total.ms`, the sum of the seven scenarios, unless `--metric <scenario>.<field>` picks one.
- **Shape.** Climb. One hypothesis per round, keep or revert.
- **Harness.** `cd apps/imsg && bun e2e/bench/speed.ts --port <port>`, version 1 at the commit that adds this file. One fresh browser per run; Chromium headless shell, 1440x900, CPU throttled 4x, network shaped to 60 ms and 40 Mbit (the tailnet profile `load.ts` uses). Prints one JSON line per scenario, a summary with `errors` and `work` (scenarios measured, 7), then the metric. A run with an error exits 1 and prints no metric. Scenarios:

  | Scenario | Input | Done when |
  |---|---|---|
  | `cold` | navigation, empty cache and storage | a conversation row has React handlers attached |
  | `open` | click Alex Rivera, a conversation seeded with 300 messages | the newest message intersects the viewport |
  | `away` | click Jordan Lee | its newest message intersects the viewport |
  | `back` | click Alex Rivera again | the newest message intersects the viewport |
  | `scroll` | the first of the wheel steps up the open thread (600 px every 16 ms, until reached) | the oldest message intersects the viewport |
  | `today` | pick Today in the view menu | a ranked Today row is on screen |
  | `mail` | click Mail | a mail thread row is on screen |

  Each A/B runs two fixture servers from the same worktree (`IMSG_FIXTURE_DIST` serves the control's build on a second port) and interleaves arms in random order per pair, with the paired median delta and bootstrap 95% CI from hillclimb's `ab.py`, extended to every scenario field at once.
- **Case.** Harness v2 (V2 in the log): fixture servers run with `FIXTURE_BACKLOG=300`, 318 conversations over four list pages, the scale at which the sidebar's virtualized list does production work. v1 ran the 18-conversation world. Both: the fixture world plus 300 inbound messages in Alex Rivera's conversation, so history spans six pages of 50 and the run since your reply is unread. The fixture serves Convex over HTTP polling every 500 ms, not a WebSocket, so the open and scroll times include up to one poll interval of wait; the counts and the client's own render cost are what transfer to production.
- **Result.** C3 in the log, what ships (H1, H2b): scroll 1,965 to 1,642 ms, scroll shifts 7 to 2, total 3,755 to 3,430 ms; every other scenario inside noise. H3 (react-native-web cell patch) won on renders but was reverted for a CI regression it could not be cleared of.
- **Baseline, v2.** Medians at e19f3e3c over 10 pairs at 318 conversations (C1 in the log): cold 879 ms, open 285, away 236, back 177, scroll 2,050, today 111, mail 140, total 3,898. Scroll shifts 7.
- **Baseline, v1.** Medians at `origin/main` e19f3e3c over 10 pairs: cold 1,331 ms, open 352, away 311, back 272, scroll 2,544, today 154, mail 247, total 5,191. Scroll shifts 7 (5 in the thread, one row of the sidebar, one in the state strip).
- **Noise floor, v2.** One same-build pass of 10 pairs at 318 conversations: total.ms -196 (CI [-280,-52]) and scroll.ms -23 (CI [-203,-13]) read as false WINs. A v2 timing claim needs two passes and more than 200 ms on total. Component counts vary by up to ±950 on open and away.
- **Noise floor, v1.** Two same-build A/B passes of 10 pairs each, baseline against itself. Largest |median delta| per scenario: cold 78 ms, open 22, away 51, back 15, scroll 40 (CI up to ±290), today 5, mail 14, total 134. One pass called open and away a WIN at CI edges while a build ran on the same machine, so a timing verdict needs a second pass. Shifts, subs and calls are deterministic to ±0; component counts vary by up to ±350 with poll timing.
- **Smallest win kept.** A time delta larger than that scenario's noise floor, with the CI excluding zero in two passes, or a deterministic count (shifts, subs) that falls in every pair, with the mechanism shown by a probe or an attribution run (`--names 1` on a `--no-minify` export).
- **Guardrails.** No scenario regresses past its noise floor. First-visit JS stays under the ratchet in `apps/imsg/scripts/bundle-size.ratchet.ts`. No new layout shift in any scenario.
- **Regression gate.** `bun run typecheck && bun run lint && bun run test` at the root, and the fixture Playwright suite (`bun run fixture:build`, then `IMSG_FIXTURE_PREBUILT=1 bunx playwright test --config e2e/fixture.playwright.config.ts` in `apps/imsg`), green at baseline. `ratchet.playwright.ts:342` is a 50 ms send-timing check with little headroom; it counts as green only on a rerun that passes.
- **Forbidden shortcuts.**
  - Never rename a stored or public field, never loosen a validator, never leave a reader that accepts two forms.
  - Never add a `package.json` script or an env flag.
  - Never run anything against production.
  - Never special-case fixture data, the 300-message seed, or the bench's selectors in runtime code.
  - Never change what a scenario waits for, its seed, its throttling or its network shape without a `harness` row and a new baseline.
  - Never drop a feature, rewrite copy, or redesign UI to move a number. A fix that needs a visible change is described in the PR instead of made.
  - Never trade freshness for speed: a cache must stay inside what Convex's reactivity gives the same screen today.
- **Stop.** Every scenario either improved beyond its noise floor or has two attempts rejected inside noise, with at least six attempts in total, or the remaining ideas need a visible change.
