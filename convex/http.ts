import { httpRouter } from "convex/server";

import { httpAction } from "./_generated/server";
import { auth } from "./auth";
import {
  handleDiscover as handleBeeperAttachmentsDiscover,
  handleRecord as handleBeeperAttachmentsRecord,
  handleUploadUrl as handleBeeperAttachmentsUploadUrl,
} from "./beeper/sync/handleAttachments";
import { handleIngest as handleBeeperIngest } from "./beeper/sync/handleIngest";
import { handleGmailPush } from "./comma/gmailPush";
import { handleGoogleCallback } from "./comma/googleAuth";
import { handleIngest as handleCommaIngest, handleUploadUrl as handleCommaUploadUrl } from "./comma/ingest";
import { handleCallback as handleSlackCallback, handleInstall as handleSlackInstall } from "./comma/slackAuth";
import { handleSlackEvents } from "./comma/slackEvents";
import { handleT3Drafts } from "./comma/t3Drafts";
import { handleIngestContacts } from "./identity/sync/handleIngestContacts";
import {
  handleIngest as handleSavedIngest,
  handleKnown as handleSavedKnown,
  handleTriage as handleSavedTriage,
  handleUntriaged as handleSavedUntriaged,
  handleUploadUrl as handleSavedUploadUrl,
} from "./saved/http";

/**
 * HTTP Router for Convex
 * Handles incoming HTTP requests and routes them to appropriate handlers
 */
const http = httpRouter();

/**
 * Convex Auth — mounts /api/auth/* (Google OAuth callback, token refresh,
 * sign-out). These endpoints are intentionally public; the whitelist is
 * enforced in the Google provider's `profile()` callback.
 */
auth.addHttpRoutes(http);

/**
 * Todoist webhook endpoint (retired by REAP-22 stage 1).
 * Returns 410 Gone cleanly without invoking convex/todoist/webhook.ts.
 */
http.route({
  path: "/todoist/webhook",
  method: "POST",
  handler: httpAction(async () => {
    console.error("retiredByReap22: todoist/webhook");
    return new Response("retiredByReap22: todoist/webhook", { status: 410 });
  }),
});

/**
 * Beeper ingest endpoint
 * POST /beeper/ingest
 *
 * Receives batched accounts/chats/messages from the local Beeper sync script.
 * Auth: Bearer token matching the BEEPER_INGEST_SECRET env var on this
 * deployment (same value as the local script's $BEEPER_INGEST_SECRET).
 *
 * See convex/beeper/README.md for the payload shape and the local script at
 * scripts/sync-beeper.ts in this repo.
 */
http.route({
  path: "/beeper/ingest",
  method: "POST",
  handler: handleBeeperIngest,
});

/**
 * Beeper attachments — Phase B upload pipeline.
 *
 * /beeper/attachments/discover — body { mxc_ids: string[] } → which are already uploaded
 * /beeper/attachments/uploadUrl — body {} → short-lived signed PUT URL
 * /beeper/attachments/record   — body { mxc_id, convex_storage_id, ... } → register
 *
 * All three use the same Bearer-secret auth as /beeper/ingest. See
 * scripts/upload-beeper-attachments.ts in this repo for the client side.
 */
http.route({
  path: "/beeper/attachments/discover",
  method: "POST",
  handler: handleBeeperAttachmentsDiscover,
});
http.route({
  path: "/beeper/attachments/uploadUrl",
  method: "POST",
  handler: handleBeeperAttachmentsUploadUrl,
});
http.route({
  path: "/beeper/attachments/record",
  method: "POST",
  handler: handleBeeperAttachmentsRecord,
});

/**
 * Apple Contacts ingest endpoint (identity graph).
 * POST /identity/ingest-contacts
 *
 * Receives batched contact cards from imsg's server-side sync job. Each card
 * is pre-grouped (all its phones/emails belong to one person) — see
 * convex/identity/ingestContacts.ts for why. Auth: Bearer token matching
 * APPLE_CONTACTS_INGEST_SECRET on this deployment.
 */
http.route({
  path: "/identity/ingest-contacts",
  method: "POST",
  handler: handleIngestContacts,
});

/**
 * Comma bridge ingest. The Mini's bridge mirrors chat.db/BlueBubbles here.
 * POST /comma/ingest/<conversations|messages|attachments|transcript|scheduled|sync>
 * and POST /comma/ingest-upload-url. Auth: Bearer COMMA_BRIDGE_SECRET.
 */
http.route({ pathPrefix: "/comma/ingest/", method: "POST", handler: handleCommaIngest });
http.route({ path: "/comma/ingest-upload-url", method: "POST", handler: handleCommaUploadUrl });

/**
 * Comma's Slack connection: the browser leg of OAuth. Public by design; each needs a single-use state that only an
 * authed client can mint. The Slack app's redirect URL is the callback (apps/imsg/slack/manifest.json).
 */
http.route({ path: "/comma/oauth/slack/install", method: "GET", handler: handleSlackInstall });
http.route({ path: "/comma/oauth/slack/callback", method: "GET", handler: handleSlackCallback });

/** Comma's Gmail connection: Google's OAuth redirect URI. Public by design; it needs a single-use state and its PKCE verifier. */
http.route({ path: "/comma/oauth/google/callback", method: "GET", handler: handleGoogleCallback });

/** Gmail's Pub/Sub push subscription, authenticated with a Google-signed OIDC token for GMAIL_PUSH_SERVICE_ACCOUNT. */
http.route({ path: "/comma/gmail/push", method: "POST", handler: handleGmailPush });

/** Slack's Events API, signed with SLACK_SIGNING_SECRET. The Slack app's Event Subscriptions request URL. */
http.route({ path: "/comma/slack/events", method: "POST", handler: handleSlackEvents });

/**
 * T3 Code's drafts: POST /comma/t3-drafts/<upload-url|prepare|update|send|discard>, Bearer COMMA_T3_SECRET.
 * Contracts in convex/comma/t3Drafts.ts.
 */
http.route({ pathPrefix: "/comma/t3-drafts/", method: "POST", handler: handleT3Drafts });

/**
 * Saved items inbox: the X and Instagram importers and the triage pass on the
 * Mini. All POST, Bearer SAVED_INGEST_SECRET. Contracts in convex/saved/http.ts.
 */
http.route({ path: "/saved/ingest", method: "POST", handler: handleSavedIngest });
http.route({ path: "/saved/known", method: "POST", handler: handleSavedKnown });
http.route({ path: "/saved/upload-url", method: "POST", handler: handleSavedUploadUrl });
http.route({ path: "/saved/untriaged", method: "POST", handler: handleSavedUntriaged });
http.route({ path: "/saved/triage", method: "POST", handler: handleSavedTriage });

export default http;
