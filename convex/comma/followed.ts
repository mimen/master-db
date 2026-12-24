import type { TableNames } from "../_generated/dataModel";

/** How many counters the change log has; changeLog.ts says why there is more than one. */
export const SHARDS = 32;

/** The tables a device keeps, in the order a first fill reads them: what the list needs, then the messages. */
export const FOLLOWED = [
  "comma_accounts",
  "comma_conversations",
  "comma_conversation_state",
  "comma_chat_aliases",
  "people",
  "identities",
  "tags",
  "chat_crm",
  "comma_messages",
  "comma_reactions",
  "comma_attachments",
] as const satisfies readonly TableNames[];
export type FollowedTable = (typeof FOLLOWED)[number];
