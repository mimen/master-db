import { cronJobs } from "convex/server";

import { internal } from "./_generated/api";

const crons = cronJobs();

// Airtable Humans -> identity graph. Full refresh; the table's small enough
// that incremental sync isn't worth the complexity. Every 4 hours: each run reads
// every AUF Human and its contacts, about 1.2 GiB a day of AUF's Convex I/O when
// hourly, and Milad chose a graph up to 4 hours behind (AUF cost round, 2026-11-29).
crons.interval(
  "airtable-humans-sync",
  { hours: 4 },
  internal.identity.airtableSync.syncAirtableHumans
);

// Comma's Slack backstop: re-reads recent history of active Slack conversations, so a message the Events webhook
// missed lands within 15 minutes. See convex/comma/slackSync.ts.
crons.interval(
  "comma-slack-backstop",
  { minutes: 15 },
  internal.comma.slackSync.backstop
);

// Comma's Gmail backstop: a history sync of every connected mailbox, so mail a push missed lands within 5 minutes.
// See convex/comma/gmailSync.ts.
crons.interval(
  "comma-gmail-backstop",
  { minutes: 5 },
  internal.comma.gmailSync.backstop
);

// Gmail's users.watch lapses after 7 days; renew every mailbox's daily.
crons.daily(
  "comma-gmail-watch",
  { hourUTC: 11, minuteUTC: 40 },
  internal.comma.gmailSync.renewWatches
);

// The device copies' change log keeps 30 days. See convex/comma/copy.ts.
crons.daily(
  "comma-copy-trim",
  { hourUTC: 10, minuteUTC: 20 },
  internal.comma.copy.trim,
  { shard: 0 }
);

// Run daily routine task generation at midnight (00:00)
// crons.daily(
//   "daily-routine-generation",
//   { hourUTC: 8, minuteUTC: 0 }, // 8am UTC = 12am PST
//   internal.routines.crons.dailyRoutineGeneration
// );

export default crons;