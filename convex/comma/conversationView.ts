import { v, type GenericId, type Infer } from "convex/values";

import {
  conversationCrmView,
  conversationFields,
  gmailThreadFields,
  laterView,
  pendingSendState,
  type CommaConversationKind,
  type CommaPendingSendState,
  type CommaPlatform,
} from "../schema/comma/validators";

/**
 * Compact wire shape for conversation directory queries (`listConversations`, `listEmailThreads`,
 * `getConversation`, `resolveChat`, `listSnoozed`). Keeps every public field name unchanged, drops
 * unread DB internals (`_creationTime`, `conversationKey`, `chatGuids`, `rawDisplayName`,
 * `groupPhotoGuid`, `groupPhotoStorageId`, `lastMessageAt`, `unlisted`, `updatedAt`), and omits
 * falsy/null/default values and DM duplicates with strict validators.
 */
export const conversationFlagsView = v.object({
  unresponded: v.optional(v.literal(true)),
  waiting: v.optional(v.literal(true)),
  unread: v.optional(v.literal(true)),
  mutedUnresponded: v.optional(v.literal(true)),
  pinned: v.optional(v.literal(true)),
});

export const conversationParticipantView = v.object({
  address: v.string(),
  /** Omitted when null, or on a known 1-on-1 DM where it equals `displayName`. */
  name: v.optional(v.string()),
  /** Omitted when null. */
  photoUrl: v.optional(v.string()),
});

export const conversationLastMessageView = v.object({
  guid: v.string(),
  text: v.string(),
  dateCreated: v.number(),
  /** Omitted when false. */
  isFromMe: v.optional(v.literal(true)),
  /** Omitted when null, or on an inbound 1-on-1 DM where it equals `displayName`. */
  senderName: v.optional(v.string()),
  /** Omitted when false. */
  hasAttachments: v.optional(v.literal(true)),
  /** Omitted when false. */
  mentionsMe: v.optional(v.literal(true)),
  /** Present when the preview is a pending or failed send. */
  sendState: v.optional(pendingSendState),
});

export const conversationView = v.object({
  _id: v.id("comma_conversations"),
  /** Omitted when "imessage" (default). */
  platform: v.optional(v.union(v.literal("slack"), v.literal("gmail"))),
  accountId: v.optional(v.id("comma_accounts")),
  primaryChatGuid: v.optional(v.string()),
  slack: conversationFields.slack,
  gmail: v.optional(gmailThreadFields),
  displayName: v.string(),
  /** Omitted when "dm" (default). */
  kind: v.optional(v.union(v.literal("group"), v.literal("channel"), v.literal("thread"), v.literal("emailThread"))),
  /** Omitted when false. */
  isGroup: v.optional(v.literal(true)),
  participants: v.array(conversationParticipantView),
  lastMessage: v.optional(conversationLastMessageView),
  /** Omitted when false. */
  isSpam: v.optional(v.literal(true)),
  /** Omitted when false. */
  hasGroupPhoto: v.optional(v.literal(true)),
  /** Omitted when null. */
  groupPhotoUrl: v.optional(v.string()),
  /** Included only when unreadCount > 0 and chat.db reported an unread run. */
  unread: v.optional(v.object({ count: v.number(), firstAt: v.number() })),
  /** Sparse: only true flags are present; omitted altogether when all flags are false. */
  flags: v.optional(conversationFlagsView),
  /** Omitted when 0. */
  unreadCount: v.optional(v.number()),
  later: v.optional(laterView),
  /** Omitted when true (default). */
  known: v.optional(v.literal(false)),
  /** Omitted when true (default). */
  contactsAvailable: v.optional(v.literal(false)),
  /** Additional search terms beyond participant names; omitted when empty. */
  searchNames: v.optional(v.array(v.string())),
  crm: v.optional(conversationCrmView),
  thread: v.optional(v.object({ parentId: v.optional(v.id("comma_conversations")), replyCount: v.number() })),
});

export type ConversationView = Infer<typeof conversationView>;
export type ConversationFlagsView = Infer<typeof conversationFlagsView>;

export interface FullFlags {
  unresponded: boolean;
  waiting: boolean;
  unread: boolean;
  mutedUnresponded: boolean;
  pinned: boolean;
}

export function compactFlags(flags: FullFlags): ConversationFlagsView | undefined {
  const out: ConversationFlagsView = {};
  if (flags.unresponded) out.unresponded = true;
  if (flags.waiting) out.waiting = true;
  if (flags.unread) out.unread = true;
  if (flags.mutedUnresponded) out.mutedUnresponded = true;
  if (flags.pinned) out.pinned = true;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function expandFlags(flags: ConversationFlagsView | undefined): FullFlags {
  return {
    unresponded: flags?.unresponded === true,
    waiting: flags?.waiting === true,
    unread: flags?.unread === true,
    mutedUnresponded: flags?.mutedUnresponded === true,
    pinned: flags?.pinned === true,
  };
}

export interface CompactConversationInput {
  _id: GenericId<"comma_conversations">;
  platform?: CommaPlatform;
  accountId?: GenericId<"comma_accounts">;
  primaryChatGuid?: string;
  slack?: { channel: string; threadTs?: string; following?: boolean; inChannel?: boolean };
  gmail?: Infer<typeof gmailThreadFields>;
  displayName: string;
  kind: CommaConversationKind;
  isGroup: boolean;
  participants: readonly { address: string; name: string | null; photoUrl?: string | null }[];
  lastMessage?: {
    guid: string;
    text: string;
    dateCreated: number;
    isFromMe: boolean;
    senderName: string | null;
    hasAttachments: boolean;
    mentionsMe?: boolean;
    sendState?: CommaPendingSendState;
  };
  isSpam: boolean;
  hasGroupPhoto?: boolean;
  groupPhotoUrl: string | null;
  unread?: { count: number; firstAt: number };
  flags: FullFlags;
  unreadCount: number;
  later?: Infer<typeof laterView>;
  known: boolean;
  contactsAvailable: boolean;
  searchNames: readonly string[];
  crm?: Infer<typeof conversationCrmView>;
  thread?: { parentId?: GenericId<"comma_conversations">; replyCount: number };
}

export function compactConversationView(input: CompactConversationInput): ConversationView {
  const isSingleDm = !input.isGroup && input.participants.length === 1;
  const participants = input.participants.map((p) => {
    const omitName = p.name === null || (isSingleDm && input.known && p.name === input.displayName);
    return {
      address: p.address,
      ...(!omitName && p.name !== null ? { name: p.name } : {}),
      ...(p.photoUrl ? { photoUrl: p.photoUrl } : {}),
    };
  });

  const lm = input.lastMessage;
  const lastMessage = lm
    ? (() => {
        const omitSender = lm.senderName === null || (!lm.isFromMe && isSingleDm && lm.senderName === input.displayName);
        return {
          guid: lm.guid,
          text: lm.text,
          dateCreated: lm.dateCreated,
          ...(lm.isFromMe ? { isFromMe: true as const } : {}),
          ...(!omitSender && lm.senderName !== null ? { senderName: lm.senderName } : {}),
          ...(lm.hasAttachments ? { hasAttachments: true as const } : {}),
          ...(lm.mentionsMe ? { mentionsMe: true as const } : {}),
          ...(lm.sendState ? { sendState: lm.sendState } : {}),
        };
      })()
    : undefined;

  // Participant names are reconstructed on the client, so only additional search terms travel over the wire.
  const coveredNames = new Set(
    input.participants
      .map((p) => p.name?.trim().toLowerCase())
      .filter((name): name is string => Boolean(name)),
  );
  const extraSearchNames = input.searchNames.filter((term) => !coveredNames.has(term));
  const flags = compactFlags(input.flags);
  const platform = input.platform && input.platform !== "imessage" ? input.platform : undefined;
  const kind = input.kind !== "dm" ? input.kind : undefined;

  return {
    _id: input._id,
    ...(platform ? { platform } : {}),
    ...(input.accountId ? { accountId: input.accountId } : {}),
    ...(input.primaryChatGuid ? { primaryChatGuid: input.primaryChatGuid } : {}),
    ...(input.slack ? { slack: input.slack } : {}),
    ...(input.gmail ? { gmail: input.gmail } : {}),
    displayName: input.displayName,
    ...(kind ? { kind } : {}),
    ...(input.isGroup ? { isGroup: true as const } : {}),
    participants,
    ...(lastMessage ? { lastMessage } : {}),
    ...(input.isSpam ? { isSpam: true as const } : {}),
    ...(input.hasGroupPhoto ? { hasGroupPhoto: true as const } : {}),
    ...(input.groupPhotoUrl ? { groupPhotoUrl: input.groupPhotoUrl } : {}),
    ...(input.unreadCount > 0 && input.unread ? { unread: input.unread } : {}),
    ...(flags ? { flags } : {}),
    ...(input.unreadCount > 0 ? { unreadCount: input.unreadCount } : {}),
    ...(input.later ? { later: input.later } : {}),
    ...(!input.known ? { known: false as const } : {}),
    ...(!input.contactsAvailable ? { contactsAvailable: false as const } : {}),
    ...(extraSearchNames.length > 0 ? { searchNames: extraSearchNames } : {}),
    ...(input.crm ? { crm: input.crm } : {}),
    ...(input.thread ? { thread: input.thread } : {}),
  };
}
