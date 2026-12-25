---
name: verify
description: Verify changes to Comma (apps/imsg) and master-db Convex functions using proof against the built web app and a throwaway local Convex backend.
---

# Verify convex-db

Run `proof` from your worktree before saying any change works, is fixed, or is ready:

```bash
~/Documents/milad-vault/ClaudeConfig/bin/proof run
```

`proof run` finds affected Comma pages, builds the production fixture bundle, opens old and new builds at phone, laptop, and wide widths, and reports WORKS, BROKEN, or CAN'T CHECK with screenshots. Include `proof say` output in your reply.

For a specific flow:

```bash
proof run --app comma --page / --do "press Alex Rivera; see arrival time"
```

## Saved backend checks

Run against a throwaway local Convex backend with made-up data (never live):

- `proof job readers` — verifies hub's iMessage collector and the Messages bot still read `listConversations`.
- `proof job contacts` — verifies Apple Contacts ingest names chats, including extensions.
- `proof job triage` — verifies unresponded filtering and settling/unsettling.
- `proof job drafts` — puts drafts in iMessage and Slack through the routes T3 Code uses, with 0, 1 and 2 files, and presses Send. Taking a draft and then refusing to send it is BROKEN.
- `proof job all` — runs all saved checks.

Run `proof plan` before changing any Convex query shape; it lists outside callers such as hub and ClaudeConfig.

## Deeper drives

For longer fixture journeys (outbox, voice, reactions, agent pane), see [DRIVERS.md](../verify-imsg/DRIVERS.md). `proof` does not check Tauri desktop, Expo Go, or live production.
