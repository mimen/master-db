# Comma's Slack app

Comma reads and writes the AUF workspace (`umbrellafriends`, team `T066U9Q8F99`) as Milad, through a user token on a custom app named Comma that lives inside the workspace. `manifest.json` is the app's whole configuration. It has user scopes only: Comma has no bot user and asks for no bot scopes. Token rotation stays off, so the user token never expires and nothing refreshes it.

The write scopes carry Comma's Slack lane (`convex/comma/slackLane.ts`): `chat:write` sends, replies, edits and deletes, `reactions:write` reacts, and the `*:write` conversation scopes mark a conversation read. `files:write` waits for attachments.

A send carries its clientKey in Slack message metadata (event type `comma_send`). When a send's answer is lost, Comma reads the conversation's recent history at 20 seconds and 2 minutes and matches that clientKey, or Milad's user id and the exact text, so the send lands without being posted twice.

The app subscribes, on Milad's behalf, to messages in DMs, group DMs, public and private channels, to reactions added and removed, and to profile changes. Slack posts them to `POST /comma/slack/events`, signed with the app's signing secret. Comma keeps every DM and group DM message, the threads Milad started, replied in or is mentioned in, and everything in the channels listed on the account's `slackChannels`; everything else is dropped before any write. A reaction lands on a message Comma keeps (`reactions:read` covers both reaction events). Read-marker events are not subscribed: Slack sends them only over RTM.

## Setup

Run these in order from the repo root. Comma's production is the Convex deployment `dev:<comma-deployment>` (production despite the prefix), whose site is `https://<comma-deployment>.convex.site`. The real name is `CONVEX_DEPLOYMENT` in the primary checkout's `.env.local`; this public repository uses `<comma-deployment>` in its place. Never use `--prod`: it names a different deployment.

1. Deploy the Convex functions that serve the URLs in `manifest.json` with `CONVEX_DEPLOYMENT=dev:<comma-deployment> bunx convex dev --once`, then check that the events URL answers: `curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<comma-deployment>.convex.site/comma/slack/events` prints `500` until the signing secret is set (step 5) and `401` after. A `404` means the route is not deployed.
2. Create the app at <https://api.slack.com/apps> with **Create New App**, then **From an app manifest**. Pick the `umbrellafriends` workspace and paste `manifest.json`, with `your-deployment` replaced by the real deployment name. Slack verifies the events URL only once the signing secret is set, so if it reports the URL as unverified, finish step 5 and press **Retry** on the app's **Event Subscriptions** page.
3. On the app's **Basic Information** page, copy the Client ID, the Client Secret and the Signing Secret into a new 1Password item in `Sol` named `Comma Slack App`. Add the item to the credential map.
4. Generate the token key and store it in the same item as `COMMA_TOKEN_KEY`:

   ```bash
   echo "1:$(openssl rand -base64 32)"
   ```

5. Set the Convex environment variables on production:

   ```bash
   export CONVEX_DEPLOYMENT=dev:<comma-deployment>
   bunx convex env set SLACK_CLIENT_ID "$(op read 'op://<vault>/<slack-app-item>/client id')"
   bunx convex env set SLACK_CLIENT_SECRET "$(op read 'op://<vault>/<slack-app-item>/client secret')"
   bunx convex env set COMMA_TOKEN_KEY "$(op read 'op://<vault>/<slack-app-item>/COMMA_TOKEN_KEY')"
   bunx convex env set SLACK_SIGNING_SECRET "$(op read 'op://<vault>/<slack-app-item>/signing secret')"
   ```

6. In Comma, open **Settings**, then **Accounts**, then **Connect** beside Slack, and approve the install as Milad. The tab ends on "Slack is connected", and Settings shows the workspace as connected. Connecting starts the 90-day backfill, which paces itself under Slack's rate limits; its progress is the `slack:backfill` row in `comma_sync_state` (`step` reaches `done`).
7. Send Milad a Slack DM from another account. It shows in Comma's Messages within seconds.

To keep a channel, open **Settings**, then **Accounts**, and turn on the channel under Slack's **Channels**. Following it reads its last 90 days and its threads under the sync row `slack:backfill:<channel>`; turning it off stops new messages and keeps what Comma holds.

## Changing the manifest

Edit `manifest.json`, then push it to the live app with `apps.manifest.update` (app id and an app configuration token) or paste it on the app's **App Manifest** page. A change to event subscriptions whose scopes the token already holds needs no reinstall; a new scope does, and Slack then asks Milad to reinstall from the app's settings.

## Rotating the token key

Set `COMMA_TOKEN_KEY` to a new version (`2:<base64>`), then reconnect Slack from Settings. A token sealed under the old version no longer opens, so Comma stops reading Slack until the reconnect.
