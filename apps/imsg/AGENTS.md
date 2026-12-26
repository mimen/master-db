# imsg — agent operating notes

Universal Messages client (Expo Router; **installed iOS app with EAS OTA** + **web**; Expo Go for development) + Bun/Hono server
fronting the Mac Mini's BlueBubbles. Read `CONTEXT.md` for the domain model/vocabulary.

## Repo layout (important)

- Lives in the **master-db monorepo** at `apps/imsg`. `~/Programming/Repos/imsg` is a
  **symlink**: on the laptop → `convex-db/apps/imsg` (the primary checkout); on the Mini →
  `master-db/apps/imsg`. The pre-migration standalone repo is parked at
  `~/Programming/Repos/imsg.pre-migration-backup` on both machines.
- **The server runs ONLY on the Mini.** Every client uses
  `https://<mini-host>.<your-tailnet>.ts.net:8447` (web/PWA/desktop) or Expo Go; there is no
  resident laptop server, so the Mini's Overlay DB lives in one place. Branches
  changing server code use the deployment command's scratch DB mode.
- Client: `client/` (Expo, SDK **57**). Expo Go from the App Store runs exactly one SDK, so
  the client SDK must match the current App Store Expo Go major; when Expo Go moves, the
  phone shows "project uses SDK N, installed is SDK M" until the client is bumped. Expo Go 57+
  on a physical iPhone also requires a signed manifest: `comma:expo` reads `EXPO_TOKEN` (account
  `mimen1994`, EAS project in `app.json`) from `~/.config/comma/expo-token` on the Mini, and the
  phone's Expo Go must be signed in to the same account. Server: `server/`. Shared types/logic: `shared/`
  (imported as `@shared/*` by the server and the client).
- Desktop shell: `desktop/` (Tauri v2). Thin remote window — loads the Mini tailnet
  URL with native AppKit chrome and menu. `bun run dev:desktop` is the only supported
  development launcher; it derives a branch-specific Comma Dev identity.

## The Mini serves TWO things — and they read from DIFFERENT sources

1. **Web / dock app** (`com.milad.imsg`, loopback port 8377): serves the built `client/dist/`.
   Tailscale Serve exposes it at HTTPS port 8447. Updated by shipping a fresh `dist/`.
2. **Native / Expo Go** (`com.milad.imsg-expo`, port 8081): the Expo dev server bundles
   from the **`client/src` source tree on the Mini**. Updated only by **`git pull` on the
   Mini** — an rsync of `dist/` does NOT touch it. The installed iOS app reads neither: it runs
   the EAS update that `deploy.sh` publishes (see DEPLOY.md, "iOS app").

⚠️ **The #1 deploy footgun:** rsyncing `dist/` updates the web app but NOT Expo Go. If a
fix "isn't landing on the phone," the Mini's source is stale — you forgot the `git pull`.

## Deployment

Read [`DEPLOY.md`](DEPLOY.md) before changing or operating delivery. The canonical paths are:

```bash
bun run dev:desktop
bun run deploy:branch -- --dry-run
bun run deploy:branch
bun run deploy:status
bun run deploy:install-laptop-agents
bun run deploy:activate  # bootstrap the first staged shell from an older installed Comma
bun run deploy:verify
bun run deploy:cleanup
```

A merge to `main` automatically deploys production through the Mini runner. The gate runs
typecheck, lint, and tests; builds web in a sibling directory; builds immutable shell bytes;
atomically activates web; restarts and health-checks the services; then publishes release
pointers. The checked-in LaunchAgent installer gives the Mini processes `comma:server`,
`comma:expo`, `comma:ai` and `comma:agent` argv identities. `comma:ai` (`server/ai/main.ts`) runs the
`ai` outbox lane (suggestions, identify, feedback, Whisper transcription), the `aiBackground` lane (suggestion
precompute, person summaries) and the Today build; it reads
and writes only Convex, needs no `BB_PASSWORD`, shares the Overlay file with `comma:server`, and logs to
`~/Library/Logs/comma-ai.log`. `comma:agent` (`server/agent/`) runs the agent
pane's Claude Agent SDK sessions; it idles without a heartbeat unless `COMMA_AGENT_ENABLED=true`
is in the Mini's `apps/imsg/.env`, and logs to `~/Library/Logs/comma-agent.log`. Do not rsync `dist`, run raw `tauri dev`, copy worktree apps
into Applications, or manually replace a running production bundle. Production-identical
shell runtime is restricted to `/Users/mimen/Applications/Comma.app`; the Mini may build
that artifact but never launches it. Web and shell updates activate through the in-app Reload
and Restart banners.

## The agent runner's shared core

Other runners vendor part of `server/agent/` and check their copies against this one, so these
files stay free of anything Comma-specific: `assistant-streaming.ts`, `models.ts`, `normalize.ts`,
`query-fake.ts`, `session.ts`, `sessions-core.ts`, `title.ts`, their tests, `agent-core.ts`, and
`server/bridge/retry.ts`. What Comma adds lives beside them in `sessions.ts` (how a session starts
and what a message sends), `tool-summaries.ts`, `context.ts`, `tools.ts`, `attachments.ts` and
`convex-port.ts`. A fix to the core lands here first; each vendoring repository then runs
`agent-core.ts sync <commit>`, whose header explains the check.

## Convex architecture

- The [bridge](server/bridge/) (`comma:server`) mirrors Messages history, BlueBubbles events and media
  into Convex, and drains the `imessage` outbox lane; `comma:ai` drains the `ai` lane (see "Outbox lane"
  in `CONTEXT.md`). An iMessage command runs through the route Convex stamped on its row (see "Route" in
  `CONTEXT.md`). Each executor reports its own status row (see "Executor status").
- A change to the outbox's Convex functions or arguments deploys to Convex before the merge that
  ships the Mini side, because a merge to `main` deploys only the Mini.
- Convex owns Comma's triage state (settles, pins, mutes, marked-unread, read times and the
  clear log). Clients write it with `comma/triage` mutations; only a read reaches the Mini, for
  iMessage's read receipt. See "Triage state" in `CONTEXT.md`.
- The [`comma_*` tables](../../convex/schema/comma/) store conversations, messages,
  attachments, conversation state, drafts, scheduled messages, triage, sync state, and outbox commands.
  The bridge's ingest contract is pinned by `convex/comma/bridgeContract.test.ts`, which runs the Mini's
  bridge against the Convex functions under convex-test.
- Every mutation in `convex/comma` and `convex/identity` is built with `mutation` or `internalMutation` from
  `convex/comma/changeLog.ts`, which add one line to a change log when they write a table a device keeps. Devices follow it
  through `comma/copy`. ESLint refuses the generated builders there. A row written any other way (the dashboard, an import)
  never reaches a device's copy until `comma/copy:raiseVersion` makes every device fill again.
- Clients read and send every feature through Convex. The client never calls the Mini except
  for session and release routes, `GET /api/convex-token`, `GET /api/deploy/status` and `GET /api/deploy/ios`.
  They never sign in: the [auth provider](client/src/lib/convex-auth.tsx)
  fetches a Convex session from the Mini's `GET /api/convex-token`, which the Mini mints with the
  `tailnet` credentials provider and the bridge secret. Port 8447 is tailnet-only, so tailnet
  membership is the login; Convex's `authed*` guards still reject callers from the open internet.
  The route answers Comma's own page or a caller that sends `X-Comma-Client`, so a program on the Mini that follows a
  redirect to it gets nothing. Scripts outside this repo send the header too.
  Each device also holds its own session ([own-session.ts](client/src/lib/own-session.ts)), minted
  weekly by `GET /api/convex-token?session=1` and renewed against Convex directly, so an open client
  stays signed in while the Mini is down. Never share one refresh token between holders: Convex Auth
  revokes the whole session when a used one is replayed. While neither the Mini nor Convex can be asked, the page
  waits, says that it is offline ([sign-in.ts](client/src/lib/sign-in.ts)) and sends Convex nothing. Only Convex
  refusing the device's own session, with no token from the Mini either, signs it out; then the device copy erases itself.
- The Mini's HTTP routes are session and release routes plus `GET /api/health` for deployment
  checks. Release routes include `/api/deploy/status`, `/api/deploy/ios`, `/api/desktop-release`,
  `/api/desktop-release/artifact/:filename`, and `/api/desktop-version`. It also serves static
  files and the SPA, with a 404 boundary for unknown `/api/*` paths. Feature REST routes and
  `/events` are gone; the bridge still uses the local services directly.
- **Agents call authed functions as Milad** from the repo root with
  `bunx convex run --identity '{"subject":"agent","email":"<owner-email>"}' <fn> '<args>'`,
  with `<owner-email>` set to `ALLOWED_EMAIL` from `convex/_lib/authed.ts`;
  the `authed*` guards accept that admin identity. A plain `convex run` is rejected as Unauthorized.
  Reads are free. Writes (outbox commands) change real data: only for what Milad asked.
  `bun scripts/settle.ts <conversationId|name> ...` settles conversations the way ⌘E does and reports
  Convex's answer.
- Convex functions deploy separately from the repo root with
  `CONVEX_DEPLOYMENT=dev:<comma-deployment> bunx convex dev --once`. A push to main deploys only imsg.

## Gotchas

- imsg imports use `GenericId<"table">` from `convex/values` and `Infer` from schema validators,
  not `convex/_generated/dataModel.d.ts`, which is absent on the Mini.
- The entire imsg suite must pass in one `bun test` process. Module mocks leak across files,
  so prefer injected dependencies over `mock.module`.

- **`.env` is NOT in the checkout** (gitignored). Local server runs need
  `BB_URL/BB_PASSWORD/HOST/PORT/DB_PATH`; keep `HOST=127.0.0.1`. The Mini's
  `apps/imsg/.env` has them. BlueBubbles supplies all message history.
- **Overlay DB (`imsg.db`) and `.cache/avatars/`** hold bridge cursors, AI caches, transcripts,
  the rollback copy of the old triage tables, and contact photos. Carry them on any checkout
  move and never commit them.
- Contact avatars: run `bun scripts/export-avatars.ts` **on the Mini**
  after contact-photo changes; BlueBubbles itself returns no avatars.
- master-db `bun.lock` churns across sessions — `git checkout -- **/bun.lock` before pull.
- Test shared UI/business behavior in the browser fixture (`bun run e2e:fixture`; README "Tests"). It
  refuses a port another server holds, so run on your own with `IMSG_FIXTURE_PORT=<port>`, and set
  `IMSG_FIXTURE_REUSE=1` only for a fixture server this checkout started. Use Expo Go for iOS seams and
  `bun run dev:desktop` for native shell seams. Production clients expose explicit update
  banners instead of relying on cache-clearing rituals.
- Run `bun install` at the **repo root as well as** `apps/imsg` and `apps/imsg/client`. The root
  install supplies hoisted dependencies the other two do not.
