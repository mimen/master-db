import { stripServiceSuffix } from "./address";
import type { ConversationKind, Platform, TapbackType } from "./types";

/**
 * What a conversation's route can do, as data. Convex rejects a command its route's profile does not
 * support, and the client greys the control with the same reason. iMessage's routes differ by service, so
 * each feature lists the services that carry it; Slack has one service.
 */

/** The service a route runs on. RCS is kept apart from SMS here, though both draw green. */
export type RouteService = "iMessage" | "SMS" | "RCS" | "Slack" | "Gmail";

export interface ProfileRoute {
  platform: Platform;
  service: RouteService;
  isGroup: boolean;
}

export type Feature =
  | "send" | "react" | "emojiReact" | "reply" | "edit" | "unsend" | "deleteMessage" | "typing" | "mentions"
  | "schedule" | "call" | "faceTimeLink" | "attachments" | "voiceMemo" | "contactCard"
  | "rename" | "participants" | "leaveGroup" | "deleteChat";

/** How a route draws beside a name: its glyph in its theme colour. The label is what a screen reader says for it. */
export interface PlatformBadge {
  readonly label: string;
  readonly color: "accent" | "sms" | "icon";
  readonly glyph: "bubble" | "slack" | "mail" | "dot";
}

/** What a screen reader says for a source glyph. The personal mailbox is named; the work one is plain Gmail. */
export function sourceLabel(badge: PlatformBadge, personal = false): string {
  return badge.glyph === "mail" && personal ? `${badge.label}, personal` : badge.label;
}

/** A handle no route reaches, such as an Instagram username. */
export const UNREACHED_BADGE: PlatformBadge = { label: "Other", color: "icon", glyph: "dot" };

interface FeatureRule {
  services: readonly RouteService[];
  /** Exists only in a group. In a one-to-one conversation the control is absent, not greyed. */
  groupOnly?: true;
  /** BlueBubbles runs it only through its Private API. */
  privateApi?: true;
  /** The Mac must also advertise this, beyond the Private API. */
  needs?: "emojiReactions";
  /** Completes "<service> can't …". */
  cant: string;
  /** Replaces "<service> can't …" for a feature the platform has but Comma does not run yet. */
  soon?: string;
}

/** What a conversation wants from the user, read off its last message: a reply, their reply, or nothing. */
export type Attention = "needsYou" | "waiting" | "none";

/** Where a conversation sits against the screening boundary of the type lens and Today. Bulk is mail sent to a list. */
export type Screening = "known" | "stranger" | "spam" | "bulk";

/** What screening reads. `bulk` is set at ingest on email threads (convex/comma/gmailMessage.ts). */
export interface Screened {
  isSpam: boolean;
  known: boolean;
  bulk?: boolean;
}

export interface LastForAttention {
  isFromMe: boolean;
  mentionsMe?: boolean;
}

/** What attention reads of a conversation. `following`: false on a thread that isn't the user's. */
export interface AttentionConversation {
  kind: ConversationKind;
  following?: boolean;
  participants?: readonly { address: string }[];
}

/** The rules core logic asks a platform, beyond what its routes can do. */
export interface PlatformRules {
  /** `last.mentionsMe`: the last message names the user, set at ingest. */
  attention(conversation: AttentionConversation, last: LastForAttention | null): Attention;
  screening(conversation: Screened): Screening;
  /** A sender keeps one live reaction per message, and a new one replaces theirs. Otherwise each key stands alone. */
  oneReactionPerSender: boolean;
}

const EVERY: readonly RouteService[] = ["iMessage", "SMS", "RCS"];
const IMESSAGE: readonly RouteService[] = ["iMessage"];
/** Messages sends tapbacks and threaded replies over RCS; chat.db holds both from Milad's RCS chats. */
const NOT_SMS: readonly RouteService[] = ["iMessage", "RCS"];

/** Everything a platform declares. A service the platform does not run on has no badge or placeholder. */
export interface PlatformProfile extends PlatformRules {
  name: string;
  badges: Partial<Record<RouteService, PlatformBadge>>;
  /** How long after sending a message the platform still edits or unsends it. */
  editWindowMs: number;
  unsendWindowMs: number;
  /** What the message menu calls unsending. */
  unsendLabel: string;
  composer: {
    placeholder: Partial<Record<RouteService, string>>;
    /** The placeholder names the conversation: "Message #bookings". */
    namesConversation?: true;
    /** On desktop, Enter sends and Shift+Enter starts a new line. */
    enterSends: boolean;
    /** What the "Send with" menu lists. Only the conversation's own service can be picked: the outbox has no per-message service. */
    services: readonly RouteService[];
  };
  /** The named reactions a react command may send where "react" is supported; emoji go through "emojiReact". */
  reactions: readonly string[];
  features: Record<Feature, FeatureRule>;
}

/** An SMS short code ("22395", maybe with a service suffix) or an RCS business agent: a sender nobody replies to. */
const isAutomatedAddress = (raw: string): boolean => {
  const address = stripServiceSuffix(raw);
  return /^\d{5,6}$/.test(address) || /@rbm\.goog$/i.test(address);
};

const isAutomated = ({ participants = [] }: AttentionConversation): boolean =>
  participants.length > 0 && participants.every((participant) => isAutomatedAddress(participant.address));

const IMESSAGE_BADGE: PlatformBadge = { label: "iMessage", color: "accent", glyph: "bubble" };
// RCS draws as SMS: BlueBubbles reports its messages as SMS.
const SMS_BADGE: PlatformBadge = { label: "SMS", color: "sms", glyph: "bubble" };

export const IMESSAGE_PROFILE = {
  name: "iMessage",
  badges: { iMessage: IMESSAGE_BADGE, SMS: SMS_BADGE, RCS: SMS_BADGE },
  editWindowMs: 15 * 60_000,
  unsendWindowMs: 2 * 60_000,
  unsendLabel: "Undo send",
  composer: {
    placeholder: { iMessage: "iMessage", SMS: "Text Message", RCS: "Text Message" },
    enterSends: true,
    services: ["iMessage", "SMS"],
  },
  /**
   * Every inbound last message is owed a reply, and every outbound one waits on theirs, in a dm or a group alike. A
   * conversation with only automated senders wants nothing.
   */
  attention: (conversation: AttentionConversation, last: LastForAttention | null): Attention =>
    last === null || isAutomated(conversation) ? "none" : last.isFromMe ? "waiting" : "needsYou",
  /** Apple's junk flag screens; otherwise a participant who resolves to a named person makes the conversation known. */
  screening: (conversation: Screened): Screening =>
    conversation.isSpam ? "spam" : conversation.known ? "known" : "stranger",
  oneReactionPerSender: true,
  /** The tapbacks a react command may send where "react" is supported. */
  reactions: ["love", "like", "dislike", "laugh", "emphasize", "question"] as const satisfies readonly TapbackType[],
  features: {
    send: { services: EVERY, cant: "send messages" },
    react: { services: NOT_SMS, privateApi: true, cant: "send reactions" },
    // chat.db holds emoji tapbacks sent over RCS, Milad's own included. BlueBubbles 1.9.12 sends only the six named
    // ones; a server that can send emoji says so in server info (server#839/#870, which need macOS 26).
    emojiReact: { services: NOT_SMS, privateApi: true, needs: "emojiReactions", cant: "send emoji reactions" },
    reply: { services: NOT_SMS, privateApi: true, cant: "reply to a message" },
    edit: { services: IMESSAGE, privateApi: true, cant: "edit messages" },
    unsend: { services: IMESSAGE, privateApi: true, cant: "unsend messages" },
    deleteMessage: { services: EVERY, privateApi: true, cant: "delete messages" },
    typing: { services: IMESSAGE, privateApi: true, cant: "show typing" },
    mentions: { services: IMESSAGE, groupOnly: true, privateApi: true, cant: "mention people" },
    schedule: { services: EVERY, cant: "schedule messages" },
    // A call opens FaceTime on this device, so it needs no Private API.
    call: { services: EVERY, cant: "call" },
    faceTimeLink: { services: EVERY, privateApi: true, cant: "send FaceTime links" },
    attachments: { services: EVERY, cant: "send attachments" },
    voiceMemo: { services: EVERY, cant: "send voice messages" },
    contactCard: { services: EVERY, cant: "send contact cards" },
    rename: { services: IMESSAGE, groupOnly: true, privateApi: true, cant: "name a group" },
    participants: { services: IMESSAGE, groupOnly: true, privateApi: true, cant: "add or remove people" },
    leaveGroup: { services: IMESSAGE, groupOnly: true, privateApi: true, cant: "leave a group" },
    deleteChat: { services: EVERY, privateApi: true, cant: "delete conversations" },
  } satisfies Record<Feature, FeatureRule>,
} satisfies PlatformProfile;

/** What Comma runs on Slack. */
const SLACK_LIVE: readonly Feature[] = ["send", "react", "emojiReact", "reply", "edit", "unsend", "schedule"];
/** What Slack has that Comma does not run yet. The rest Slack lacks. */
const SLACK_SOON: readonly Feature[] = ["mentions", "attachments"];

/** Milad's Slack workspace, as Milad through a user token. */
export const SLACK_PROFILE: PlatformProfile = {
  name: "Slack",
  badges: { Slack: { label: "Slack", color: "icon", glyph: "slack" } },
  // Slack's default lets a member edit or delete their own message at any time.
  editWindowMs: Infinity,
  unsendWindowMs: Infinity,
  // Slack's delete removes the message for everyone, which is Comma's unsend.
  unsendLabel: "Delete",
  composer: { placeholder: { Slack: "Message" }, namesConversation: true, enterSends: true, services: ["Slack"] },
  /**
   * A dm, group dm or a thread the user follows (started, replied in, was mentioned in, or one in a DM) follows
   * iMessage's rule. A thread the user doesn't follow wants nothing: a mention in it makes it followed. A channel needs
   * the user only when its last message is someone else's and mentions them, and it never waits on anyone.
   */
  // ponytail: a mention buried by later channel chatter drops out of To review; carrying it needs a mention anchor in triage.
  attention: (conversation, last) => conversation.kind === "channel" ? (last && !last.isFromMe && last.mentionsMe ? "needsYou" : "none")
    : conversation.kind === "thread" && conversation.following === false ? "none"
      : IMESSAGE_PROFILE.attention(conversation, last),
  /** Everyone in the workspace reached the user through a workspace the user administers, so no Slack conversation is screened. */
  screening: () => "known",
  oneReactionPerSender: false,
  /** The tray's quick emoji. The picker offers more; the Slack lane refuses one it has no Slack name for. */
  reactions: ["emoji:👍", "emoji:❤️", "emoji:😂", "emoji:🙏", "emoji:🔥", "emoji:👀"],
  // iMessage's rules name each feature and whether it is group-only; Slack runs its live ones on its one service.
  features: Object.fromEntries((Object.entries(IMESSAGE_PROFILE.features) as [Feature, FeatureRule][]).map(
    ([feature, { privateApi: _privateApi, needs: _needs, ...rule }]): [Feature, FeatureRule] => [feature, {
      ...rule, services: SLACK_LIVE.includes(feature) ? ["Slack"] : [],
      ...(SLACK_SOON.includes(feature) ? { soon: "Not in Comma's Slack yet" } : {}),
      ...(feature === "deleteMessage" ? { cant: "delete a message just for you" } : {}),
    }],
  )) as Record<Feature, FeatureRule>,
};

/** What Comma runs on Gmail. Attachments ride on the email the composer sends. */
const GMAIL_LIVE: readonly Feature[] = ["send", "reply", "schedule", "attachments"];
/** What Gmail has that Comma does not run yet. Reactions, edits, typing and the rest Gmail lacks. */
const GMAIL_SOON: readonly Feature[] = [];

/** Milad's Google Workspace mailbox. The email composer replaces the chat composer. */
export const GMAIL_PROFILE: PlatformProfile = {
  name: "Gmail",
  badges: { Gmail: { label: "Gmail", color: "icon", glyph: "mail" } },
  editWindowMs: 0,
  unsendWindowMs: 0,
  unsendLabel: "Undo send",
  composer: { placeholder: { Gmail: "Reply" }, enterSends: false, services: ["Gmail"] },
  /** A thread follows iMessage's rule: an inbound last message is owed a reply, an outbound one waits on theirs. */
  attention: IMESSAGE_PROFILE.attention,
  /** Bulk mail is its own verdict; otherwise a sender who resolves to a person makes the thread known. */
  screening: (conversation) => conversation.bulk ? "bulk" : IMESSAGE_PROFILE.screening(conversation),
  oneReactionPerSender: true,
  reactions: [],
  features: Object.fromEntries((Object.entries(IMESSAGE_PROFILE.features) as [Feature, FeatureRule][]).map(
    ([feature, { privateApi: _privateApi, needs: _needs, ...rule }]): [Feature, FeatureRule] => [feature, {
      ...rule, services: GMAIL_LIVE.includes(feature) ? ["Gmail"] : [], ...(GMAIL_SOON.includes(feature) ? { soon: "Not in Comma's Gmail yet" } : {}),
    }],
  )) as Record<Feature, FeatureRule>,
};

/** How each named tapback looks, for readers on any platform. */
export const TAPBACK_GLYPHS: Readonly<Record<TapbackType, string>> = {
  love: "❤️", like: "👍", dislike: "👎", laugh: "😂", emphasize: "‼️", question: "❓",
};

/**
 * A reaction's key: a named tapback's name, or `emoji:` and the emoji for an emoji tapback ("emoji" alone when
 * the emoji could not be read).
 */
export function tapbackKey(type: string, emoji?: string): string {
  return type === "emoji" ? (emoji ? `emoji:${emoji}` : "emoji") : type;
}

export function isEmojiKey(key: string): boolean {
  return key === "emoji" || key.startsWith("emoji:");
}

/** The emoji an `emoji:` key carries, or null for any other key. */
export function keyEmoji(key: string): string | null {
  return key.startsWith("emoji:") ? key.slice("emoji:".length) || null : null;
}

export const PROFILES: Readonly<Record<Platform, PlatformProfile>> = { imessage: IMESSAGE_PROFILE, slack: SLACK_PROFILE, gmail: GMAIL_PROFILE };

/** What the conversation's platform says it wants from the user. */
export function attentionOf(conversation: AttentionConversation & { platform: Platform }, last: LastForAttention | null): Attention {
  return PROFILES[conversation.platform].attention(conversation, last);
}

/** The conversation's platform's screening verdict. */
export function screeningOf(conversation: Screened & { platform: Platform }): Screening {
  return PROFILES[conversation.platform].screening(conversation);
}

/**
 * Whether an email's remote images load without asking: a known sender's do, and so do a mailing list's the user gets
 * regularly. A stranger's and spam wait for Load images. Spam is checked first because Gmail screens bulk before spam.
 * Tracking pixels never reach the reader either way (convex/comma/emailHtml.ts).
 */
export function loadsRemoteImages(conversation: Screened & { platform: Platform }, regularSender: boolean): boolean {
  if (conversation.isSpam) return false;
  const screening = screeningOf(conversation);
  return screening === "known" || (screening === "bulk" && regularSender);
}

export type Support = { ok: true } | { ok: false; reason: string };

const OK: Support = { ok: true };

/** A chat GUID's service prefix as a route service. An unknown prefix sends as iMessage. */
export function routeService(prefix: string): RouteService {
  return prefix === "SMS" || prefix === "RCS" ? prefix : "iMessage";
}

/** The service a message sent through the route draws as: RCS draws green, as BlueBubbles reports its messages as SMS. */
export function messageService(service: RouteService): "iMessage" | "SMS" {
  return service === "iMessage" ? "iMessage" : "SMS";
}

export function platformBadge(route: Pick<ProfileRoute, "platform" | "service">): PlatformBadge {
  return PROFILES[route.platform].badges[route.service] ?? UNREACHED_BADGE;
}

/** The badge of every service a platform sends on, once each, in profile order. */
export function platformServiceBadges(platform: Platform): PlatformBadge[] {
  return [...new Set(Object.values(PROFILES[platform].badges).filter((badge) => badge !== undefined))];
}

export interface ComposerConfig {
  readonly placeholder: string;
  readonly badge: PlatformBadge;
  readonly enterSends: boolean;
  /** The "Send with" menu: the route's own service first, then the rest, which can't be picked yet. */
  readonly serviceOptions: readonly PlatformBadge[];
  readonly editWindowMs: number;
}

/** `name` is the conversation's, for a platform whose placeholder names it. */
export function composerConfig(route: Pick<ProfileRoute, "platform" | "service">, name?: string): ComposerConfig {
  const profile = PROFILES[route.platform];
  const badge = platformBadge(route);
  const others = profile.composer.services.flatMap((service) => profile.badges[service] ?? []).filter((option) => option !== badge);
  const placeholder = profile.composer.placeholder[route.service] ?? "";
  return {
    placeholder: profile.composer.namesConversation && name ? `${placeholder} ${name}` : placeholder,
    badge,
    enterSends: profile.composer.enterSends,
    serviceOptions: [badge, ...others],
    editWindowMs: profile.editWindowMs,
  };
}

/** What the Mac can do right now, from its bridge state. */
export interface BridgeSupport {
  privateApi: boolean;
  emojiReactions?: boolean;
}

/**
 * Whether the route can do `feature`, and if not, the reason to show. Null when the feature does not exist
 * in this conversation at all. `bridge` is the Mac's live state; Convex leaves it out and lets the bridge fail.
 */
export function support(route: ProfileRoute, feature: Feature, bridge: BridgeSupport = { privateApi: true, emojiReactions: true }): Support | null {
  const rule: FeatureRule = PROFILES[route.platform].features[feature];
  if (rule.groupOnly && !route.isGroup) return null;
  if (!rule.services.includes(route.service)) return { ok: false, reason: rule.soon ?? `${route.service} can't ${rule.cant}` };
  if (rule.privateApi && !bridge.privateApi) return { ok: false, reason: "Needs the Mac's Private API" };
  if (rule.needs === "emojiReactions" && !bridge.emojiReactions) return { ok: false, reason: "The Mac's BlueBubbles can't send emoji reactions yet" };
  return OK;
}

/** Support for sending this reaction: an emoji key needs "emojiReact", a named tapback the platform's reaction set. */
export function reactionSupport(route: ProfileRoute, reaction: string, bridge?: BridgeSupport): Support {
  const react = support(route, isEmojiKey(reaction) ? "emojiReact" : "react", bridge) ?? { ok: false, reason: "Reactions aren't available here" };
  if (!react.ok) return react;
  return keyEmoji(reaction) !== null || PROFILES[route.platform].reactions.includes(reaction)
    ? OK
    : { ok: false, reason: `${route.service} can't send that reaction` };
}
