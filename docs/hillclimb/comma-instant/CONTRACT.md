# Hill: Comma opens instantly

- **Outcome.** Milad opens the laptop or the phone and Comma is ready: the list, any conversation and any search answer at once, with or without a connection, and what's on screen is never wrong.
- **Metric.** Criteria passed out of 17, higher is better, as printed by the judge.
- **Shape.** Climb, one rung at a time.
- **Harness.** `bun judge/judge.ts <part> --target <checkout>`, outside this repository so the agent that writes the product can't edit it. It prints its own hash on every run.
- **Case.** The real Mac shell and WebKit, the real server functions on a local Convex backend, 200,000 made-up messages.
- **Baseline.** At `fdfb6087`: opening a conversation 229 ms (198 ms of it the server), search 790 ms and at most 50 results, 60.4 s to notice a connection that died in sleep, Mac app 1.7 s to a list, nothing at all without the Mini.
- **Guardrails.** First-visit JavaScript at most 212,500 bytes. No more database reads for a call that changes nothing.
- **Regression gate.** Typecheck, lint, all tests and the fixture suite.
- **Forbidden shortcuts.** Showing a stale, missing or returned message to be fast. A wrong message is worse than a slow one.
- **Stop.** 15 of 15 build criteria, then seven clean days of the old and new reading paths agreeing before the old one is deleted.
