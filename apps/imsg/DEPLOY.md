---
deployment_status: verified
deployment_production_trigger: merge to main affecting apps/imsg/** or bun.lock
deployment_branch_command: bun run deploy:branch
deployment_verify_command: bun run deploy:verify
deployment_last_assessed: 2026-08-23
---

# Comma deployment

Comma is the desktop/web product in `apps/imsg`. Its delivery chain is:

```text
Git commit → web and shell artifacts → Mini / laptop → running client → release identity
```

## Surfaces

| Surface | Destination | Identity |
| --- | --- | --- |
| Production web/API | Mini, `127.0.0.1:8377`, exposed at `https://<mini-host>.<your-tailnet>.ts.net:8447` | `/api/deploy/status` |
| iOS app | `Comma` (`com.milad.comma`), EAS internal build on channel `production` | EAS update message = source SHA; Settings shows `webSha` |
| Expo Go (development) | Mini Metro server, `exp://<mini-host>.<your-tailnet>.ts.net:8081` | pulled source revision on the Mini |
| Production desktop | `/Users/mimen/Applications/Comma.app` | bundle ID `com.milad.imsg.desktop`, embedded `CommaSourceSHA` |
| Branch preview | Branch-specific Mini port and tailnet URL | preview release at `/api/deploy/status`; branch manifest at `/__comma/manifest` |
| Branch desktop | `Comma Dev — <branch>` | branch-derived bundle ID, title, icon, URL, and SHA |

A release can be **deployed** before it is **activated**. Web activation happens when the user accepts the Reload banner. Shell activation happens when the laptop has staged the published app and the user accepts Restart.

## Canonical commands

Run from `apps/imsg` unless noted otherwise.

```bash
bun run dev:desktop                 # guarded, branch-identified native development
bun run deploy:branch -- --dry-run  # show a branch deployment without live writes
bun run deploy:branch               # push and deploy the current branch preview
bun run deploy:status               # deployed, staged, installed, activation state, and process identity
bun run deploy:verify               # require the real production web and app surfaces
bun run deploy:install-laptop-agents # install stable stager and cleanup LaunchAgents
bun run deploy:activate             # bootstrap the first staged shell from an older installed Comma
bun run deploy:rollback             # exchange Comma.app with the retained previous shell
bun run deploy:cleanup              # inspect expired branch resources
bun run deploy:cleanup -- --apply   # remove expired resources, skipping running apps
```

Production deploys automatically when `main` changes under `apps/imsg/**` or the root lockfile. The Mini self-hosted GitHub runner calls `apps/imsg/scripts/deploy.sh`; humans and CI use the same implementation.

## Production flow

1. Merge the exact change to `main`.
2. The Mini pulls `main`, installs locked dependencies, then runs imsg typecheck, lint, and tests.
3. Web builds into a sibling `.dist-staging-*` directory. If shell inputs changed, the Mini also builds immutable `Comma-<sha>.app.zip` bytes without moving `desktop/releases/current.json`.
4. Only after every required build succeeds, the completed web directory swaps atomically into `client/dist`. One prior asset set remains live for already-open clients; two prior full dist generations are retained as bounded recovery archives.
5. The Mini installs or updates the checked-in `comma:server`, `comma:expo`, `comma:ai` and `comma:agent` LaunchAgents, restarts the services, verifies local and tailnet API plus real `/` health and that `comma:ai` and `comma:agent` are running, then publishes `web-release.json` and repoints `desktop/releases/current.json`. A failed restart or health check leaves both release pointers unchanged.
6. `bun run deploy:install-laptop-agents` copies the stager and cleanup launchers into `~/Library/Application Support/Comma/Deployment` and installs LaunchAgents that depend on that stable path, never a worktree or stale primary checkout. The stager downloads and verifies size, checksum, ad-hoc signature, bundle ID, architecture, semver, and embedded SHA. It stages beside the canonical app without replacing the running bundle.
7. Comma shows Reload and Restart banners when deployed identity differs from running identity.
8. Restart uses a detached activator. It waits for Comma to exit, swaps atomically, retains `Comma.app.previous` for seven days, relaunches, and rolls back automatically if the new app does not verify.

## iOS app

The phone runs an installed internal build, not Expo Go. After the web release is live, `deploy.sh` runs `scripts/publish-ios-update.ts`, which compares the native fingerprint of the deployed SHA against EAS builds of profile `production`:

- A finished build has the fingerprint: `eas update --channel production` publishes OTA. The app downloads it on launch and on every foreground, then shows **App update ready** with Reload.
- A build for the fingerprint is in flight: nothing is published; the next deploy publishes.
- No build has it (a native dependency, plugin or `app.json` change): an EAS build starts and the log prints its link. Install it on the phone from that link. Until then the installed app keeps its last compatible update.

Each run records that runtime's build (finished, in flight or just started) in `ios-release.json` in the deploy state directory, served at `/api/deploy/ios`. An installed app on a different runtime shows **New app build** with Install, which opens the build's Expo page.

The Mini authenticates with `~/.config/comma/expo-token` (account `mimen1994`). A failed publish fails the run but leaves the web release live. Rollback is `cd client && bunx eas-cli update:republish --group <prior-group-id> --channel production`, or merging a revert.

A new device or an expired profile needs an interactive credentials pass with the App Store Connect key (`op://<vault>/<app-store-connect-key-item>`, team `458KZD965T`): register the device with `bunx eas-cli device:create`, then run `bunx eas-cli build -p ios --profile production` with `EXPO_ASC_API_KEY_PATH`, `EXPO_ASC_KEY_ID` and `EXPO_ASC_ISSUER_ID` set. The note's `.p8` sits below a prose header, so write only the `BEGIN`/`END` block to the key file.

A native change that adds an iOS capability (Push came with `expo-notifications`) fails the Mini's build with a provisioning error. EAS's own capability sync is rejected by Apple when it authenticates with the API key, so enable the capability on App ID `ZNKCRW8L2V` with a direct App Store Connect API `POST /v1/bundleIdCapabilities`, then run the interactive build with `EXPO_NO_CAPABILITY_SYNC=1` to regenerate the profile. If EAS offers to set up Push Notifications, answer No: creating an APNs key needs an Apple ID login and 2FA, which only Milad can complete. Once credentials exist, `--non-interactive` builds skip that question.

Production deploy status is visible in the GitHub Actions summary and through:

```bash
curl -s https://<mini-host>.<your-tailnet>.ts.net:8447/api/deploy/status
curl -s https://<mini-host>.<your-tailnet>.ts.net:8447/api/desktop-release
bun run deploy:status
```

`bun run deploy:verify` runs on the laptop with the canonical installed app. It renders the real production `/` in Chromium, verifies the HTML release SHA and hashed entry asset against `/api/deploy/status`, requires immutable asset caching, checks the published and installed shell identities, requires exactly one `/Users/mimen/Applications/Comma.app` process, and writes a screenshot plus JSON proof under `~/Library/Application Support/imsg-deploy/visual-proofs/`. Proofs are bounded to five releases by default. For a visual change, set `COMMA_VERIFY_EXPECT_TEXT` to changed on-screen copy; set `COMMA_VERIFY_EXPECT_VISUAL_CHANGE_FROM_SHA=<prior-sha>` to require the new screenshot to differ from a retained proof.

## Branch previews

`bun run deploy:branch` requires a clean named branch. It derives isolated ports, output paths, process identity, URL, manifest, app name, and bundle ID from the branch/worktree.

- Every branch web export embeds `preview`, the exact branch name, and the source SHA. `/api/deploy/status` returns that same branch identity in both preview modes instead of production release state.
- UI-only branches serve their own static export and proxy other `/api` routes and `/events` to the single production server. These previews have full live behavior, including real sends and mutations.
- Branches changing server code run a separate server against a scratch overlay database. They never open production `imsg.db`.
- Native branches may build a separately identified Comma Dev app. They never replace production Comma or another branch app.

Use the browser for shared UI/business behavior. Build and drive Comma Dev when the change touches native packaging, titlebar/menu behavior, permissions, updater logic, deep links, or a WebKit-specific difference.

## Resident processes

Production singletons use `comma:<role>`. Concurrent branch resources add a normalized ref:

```text
comma:server
comma:expo
comma:ai
comma:agent
comma:stager
comma:activator
comma:preview@<ref>
comma:desktop-dev@<ref>
```

The production Mini plists are rendered from `scripts/launchagents/` and installed or updated by `scripts/install-mini-launchagents.sh`; the production deploy runs that installer before its service restarts. To repair them directly on the Mini, run `bash apps/imsg/scripts/install-mini-launchagents.sh --repo "$HOME/Programming/Repos/master-db"` from the canonical checkout. Each update retains the immediately prior definitions under `~/Library/Application Support/imsg-deploy/launchagents/` and restores every changed service if the migration fails. The installer keeps Bun as the final executable and adds only argv identity through `zsh` `exec`. After the first install, smoke-test full-history search through BlueBubbles.

Do not kill processes by executable name alone. Read the full argv identity and branch manifest first.

## Recovery

- **Build fails:** the active dist and both release pointers remain unchanged.
- **Install, restart, health, or pointer verification fails after activation:** the deploy atomically restores the archived web dist and restores the prior web and shell pointers. The pulled checkout remains at the new SHA, so this is a served-web/pointer rollback rather than a source revert; the next serialized deploy retries from the canonical checkout. The workflow summary therefore shows the previous release on a failed run.
- **Web deploy is bad after a successful gate:** rollback is manual by reverting and merging to `main`. Prior web generations are bounded to two under `client/web-releases/`.
- **A bad cached service worker traps clients on an old web build:** publish the checked-in self-removing replacement worker on the Mini so every client deletes its `comma-shell-*` caches, unregisters `/sw.js`, and reloads from the network:
  ```bash
  bash ~/Programming/Repos/master-db/apps/imsg/scripts/publish-sw-uninstall.sh \
    ~/Programming/Repos/master-db/apps/imsg/client/dist
  curl -fsS -H 'Accept-Encoding: br' --compressed https://<mini-host>.<your-tailnet>.ts.net:8447/sw.js | grep -F 'registration.unregister'
  ```
  The script atomically replaces `sw.js`, `sw.js.br`, and `sw.js.gz` together so `precompressedStatic` never serves the prior brotli/gzip worker. `/sw.js` is served with `Cache-Control: no-store`, and the replacement calls `skipWaiting()`, clears `comma-shell-*` caches, unregisters itself, and navigates open tabs back to the server. Then revert or ship a fixed web release on `main` to restore normal offline caching.
- **Interrupted shell publication:** the next shell build removes dead-PID or older-than-30-minute `.tmp.*` publications. Shell retention keeps the current release, its immediate predecessor, and at most one additional release by default.
- **Shell staging fails:** production keeps running; inspect `~/Library/Logs/comma-stager.log`.
- **Shell activation fails:** the activator restores the previous app and records `~/Library/Application Support/Comma/activation.json`. If that says `rollback-failed`, the stager exits 75 until an update is installed. The app updates with the scripts inside its own bundle, so when those are at fault, keep Comma open and run `bun run deploy:activate` from a current checkout. That quits and reopens Comma, so ask the person using it first.
- **Manual shell rollback:** run `bun run deploy:rollback` while a verified `.previous` bundle exists.
- **Branch collision or residue:** run `bun run deploy:cleanup`, then apply only after inspecting its output.

## Unsafe bypasses

These paths discard the guarantees above:

- raw `tauri dev`, Cargo debug runs, or worktree/release-build apps using the production identity; production-identical runtime is accepted only from `/Users/mimen/Applications/Comma.app`;
- copying a debug `.app` into Applications;
- compiling the production shell on the laptop updater;
- replacing a running `Comma.app` bundle;
- running branch server code against production `imsg.db`;
- rsyncing only `client/dist` and assuming Expo Go source also changed;
- deleting preview ports, processes, or app data without checking their branch identity.
