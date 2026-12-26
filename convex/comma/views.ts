import type { PaginationOptions } from "convex/server";
import { v, type Infer } from "convex/values";

import { formatAddress } from "../../apps/imsg/shared/address";
import { conversationFlags, laterOf } from "../../apps/imsg/shared/chat-state";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { groupCrm } from "../identity/groupCrm";
import { personName } from "../identity/names";
import { attachmentDoc, messageDoc, reaction, type CommaConversationDoc, type CommaMessageDoc } from "../schema/comma/validators";

import { ruledOf, slack } from "./conversationIdentity";
import { findByKey, findMessage, shownInThread } from "./conversationLookup";
import { compactConversationView } from "./conversationView";
import { attachmentRead, messageRead as readMessage, scopeOf } from "./messageShape";
import { resolveConversationNames } from "./names";
import { normalizedAddress, personForNormalized } from "./personLookup";
import { reactionsOf } from "./reactionStore";

/**
 * What Comma's screens show, built from stored rows. The queries in queries.ts and history.ts run this on the server,
 * and a device runs the same code over its own copy of the rows (apps/imsg/client/src/device-copy), so the two can't
 * drift apart. Nothing here may import the generated function builders or read anything but `ctx.db` and `ctx.storage`.
 */

/** Reads the same CRM ChatSummary.crm carries: groups own theirs, a DM inherits its person's. */
async function conversationCrm(
  ctx: QueryCtx,
  conversation: CommaConversationDoc,
  person: Awaited<ReturnType<typeof personForNormalized>>,
  read: ListReader,
) {
  let base: { is_favorite?: boolean; priority?: number; tags: string[] };
  if (conversation.isGroup) {
    const [crm, tags] = await Promise.all([groupCrm.crm(ctx, conversation), groupCrm.tags(ctx, conversation)]);
    base = { is_favorite: crm?.is_favorite, priority: crm?.priority, tags: tags.map((t) => t.tag) };
  } else if (person) {
    const tags = await read.personTags(person._id);
    base = {
      is_favorite: person.is_favorite,
      priority: typeof person.priority === "number" ? person.priority : undefined,
      tags: tags.map((t) => t.tag),
    };
  } else {
    return undefined;
  }
  if (!base.is_favorite && base.priority === undefined && base.tags.length === 0) return undefined;
  return {
    ...(base.is_favorite ? { is_favorite: true } : {}),
    ...(base.priority !== undefined ? { priority: base.priority } : {}),
    ...(base.tags.length > 0 ? { tags: base.tags.sort() } : {}),
  };
}

function memo<K, V>(load: (key: K) => Promise<V>) {
  const cache = new Map<K, Promise<V>>();
  return (key: K) => {
    let value = cache.get(key);
    if (!value) {
      value = load(key);
      cache.set(key, value);
    }
    return value;
  };
}

// Shares in-flight lookups within one query execution, never across reactive executions.
// Keys are what the read depends on: a "+1… (smsfp)" sender and a "+1…" participant share
// one identity lookup, and a person reached by phone and by email is read once.
export function listReader(ctx: QueryCtx) {
  const getPerson = memo((id: Id<"people">) => ctx.db.get(id));
  const personByNormalized = memo((normalized: string) => personForNormalized(ctx, normalized, getPerson));
  let contactsAvailable: Promise<boolean> | undefined;
  return {
    person: (address: string) => personByNormalized(normalizedAddress(address)),
    contactsAvailable: () => contactsAvailable ??= ctx.db.query("identities")
      .withIndex("by_source_contact", (q) => q.eq("source", "apple_contact")).first().then((row) => row !== null),
    state: memo((id: Id<"comma_conversations">) => ctx.db.query("comma_conversation_state")
      .withIndex("by_conversationId", (q) => q.eq("conversationId", id)).unique()),
    personTags: memo((id: Id<"people">) => ctx.db.query("tags").withIndex("by_person", (q) => q.eq("person_id", id)).collect()),
    storageUrl: memo((id: Id<"_storage">) => ctx.storage.getUrl(id)),
  };
}
type ListReader = ReturnType<typeof listReader>;

/** chat.db's count for iMessage; Gmail's UNREAD labels for email. Slack reports no read state to Comma. */
export const unreadOf = (conversation: CommaConversationDoc): number => conversation.unread?.count ?? conversation.gmail?.unread ?? 0;

export async function withConversationState(
  ctx: QueryCtx,
  conversation: CommaConversationDoc,
  read = listReader(ctx),
  /** The conversation's triage state when the caller already read it in this execution; null when it has none. */
  stateRow?: Doc<"comma_conversation_state"> | null,
) {
  const state = stateRow !== undefined ? stateRow : await read.state(conversation._id);
  const ruled = ruledOf(conversation);
  // A mark-read in Comma lands here before chat.db catches up.
  const { flags, unreadCount } = conversationFlags(ruled, state ?? undefined, conversation.lastMessage ?? null,
    conversation.lastMessageAt, unreadOf(conversation));
  const people = await Promise.all(conversation.participants.map((participant) => read.person(participant.address)));
  const names = resolveConversationNames(conversation, people);
  const participants = await Promise.all(names.participants.map(async (participant, index) => {
    const person = people[index];
    return { ...participant, photoUrl: person?.photoStorageId ? await read.storageUrl(person.photoStorageId) : person?.avatar_url ?? null };
  }));
  const crm = await conversationCrm(ctx, conversation, !conversation.isGroup && people.length === 1 ? people[0] ?? null : null, read);
  const lastMessage = conversation.lastMessage;
  let senderName = lastMessage?.senderName ?? null;
  if (lastMessage && !lastMessage.isFromMe) {
    // An email thread's participants are every sender and recipient but Milad, so with one, an inbound message is theirs.
    const senderAddress = (!conversation.isGroup || ruled.kind === "emailThread") && conversation.participants.length === 1
      ? conversation.participants[0].address
      : (await findMessage(ctx, scopeOf(conversation), lastMessage.guid))?.sender?.address;
    if (senderAddress) senderName = personName(await read.person(senderAddress)) ?? formatAddress(senderAddress);
  }
  const later = laterOf(state ?? undefined);
  return compactConversationView({
    _id: conversation._id,
    platform: conversation.platform,
    accountId: conversation.accountId,
    primaryChatGuid: conversation.primaryChatGuid,
    slack: conversation.slack,
    gmail: conversation.gmail,
    displayName: names.displayName,
    kind: ruled.kind,
    isGroup: conversation.isGroup,
    participants,
    ...(lastMessage ? { lastMessage: { ...lastMessage, senderName } } : {}),
    isSpam: conversation.isSpam,
    hasGroupPhoto: conversation.hasGroupPhoto,
    groupPhotoUrl: conversation.groupPhotoStorageId ? await read.storageUrl(conversation.groupPhotoStorageId) : null,
    unread: conversation.unread,
    flags,
    unreadCount,
    ...(later ? { later } : {}),
    known: names.known,
    contactsAvailable: await read.contactsAvailable(),
    searchNames: names.searchNames,
    ...(crm ? { crm } : {}),
    ...(ruled.kind === "thread" ? { thread: await threadSummary(ctx, conversation) } : {}),
  });
}

export const stateOf = (ctx: QueryCtx, conversationId: Id<"comma_conversations">) =>
  ctx.db.query("comma_conversation_state").withIndex("by_conversationId", (q) => q.eq("conversationId", conversationId)).unique();

async function threadSummary(ctx: QueryCtx, conversation: CommaConversationDoc) {
  const { channel, threadTs } = conversation.slack!;
  const scope = scopeOf(conversation);
  const parents = await Promise.all(slack.parentKeys(channel).map((key) => findByKey(ctx, scope, key)));
  const parent = parents.find((row) => row !== null);
  const root = await findMessage(ctx, scope, slack.messageGuid(channel, threadTs!));
  return { ...(parent ? { parentId: parent._id } : {}), replyCount: root?.replyCount ?? 0 };
}

/**
 * A Slack thread is part of its DM, group DM or channel, so the list shows it only while it wants Milad: owed a reply,
 * marked unread, or pinned. A thread he doesn't follow is its channel's alone and costs the list no read; one he
 * follows reads only its triage state to decide.
 */
async function listed(read: ListReader, conversation: CommaConversationDoc): Promise<boolean> {
  if (!conversation.slack?.threadTs) return true;
  if (conversation.slack.following === false) return false;
  const state = await read.state(conversation._id);
  const { flags } = conversationFlags(ruledOf(conversation), state ?? undefined,
    conversation.lastMessage ?? null, conversation.lastMessageAt, unreadOf(conversation));
  return flags.unresponded || flags.unread || flags.pinned;
}

/** The conversations of the Messages list, newest first, before anything is read for their lines. */
export async function conversationsListed(ctx: QueryCtx, paginationOpts: PaginationOptions, read = listReader(ctx)) {
  const result = await ctx.db
    .query("comma_conversations")
    .withIndex("by_unlisted_lastMessageAt", (q) => q.eq("unlisted", undefined))
    .order("desc")
    // Email threads list in the Mail workspace, not in Messages. The index skips them once the unlisted backfill has run.
    .filter((q) => q.and(q.neq(q.field("lastMessage"), undefined), q.neq(q.field("kind"), "emailThread")))
    .paginate(paginationOpts);
  const shown = await Promise.all(result.page.map(async (conversation) => (await listed(read, conversation) ? conversation : null)));
  return { ...result, page: shown.filter((conversation) => conversation !== null) };
}

/** The Messages list, newest first. */
export async function conversationsPage(ctx: QueryCtx, paginationOpts: PaginationOptions) {
  const read = listReader(ctx);
  const result = await conversationsListed(ctx, paginationOpts, read);
  return { ...result, page: await Promise.all(result.page.map((conversation) => withConversationState(ctx, conversation, read))) };
}

/** The email threads in the inbox, newest first, before anything is read for their lines. */
export async function emailThreadsListed(ctx: QueryCtx, paginationOpts: PaginationOptions) {
  return await ctx.db
    .query("comma_conversations")
    .withIndex("by_gmailInbox_lastMessageAt", (q) => q.eq("gmail.inInbox", true))
    .order("desc")
    .filter((q) => q.neq(q.field("lastMessage"), undefined))
    .paginate(paginationOpts);
}

/** Email threads in the inbox, newest first. */
export async function emailThreadsPage(ctx: QueryCtx, paginationOpts: PaginationOptions) {
  const read = listReader(ctx);
  const result = await emailThreadsListed(ctx, paginationOpts);
  return { ...result, page: await Promise.all(result.page.map((conversation) => withConversationState(ctx, conversation, read))) };
}

export async function conversationById(ctx: QueryCtx, conversationId: string) {
  const id = ctx.db.normalizeId("comma_conversations", conversationId);
  const conversation = id ? await ctx.db.get(id) : null;
  return conversation ? await withConversationState(ctx, conversation) : null;
}

const attachmentView = v.object({
  ...attachmentDoc.fields,
  thumbUrl: v.union(v.string(), v.null()),
  originalUrl: v.union(v.string(), v.null()),
});

/**
 * A stored message as clients read it: its iMessage fields under `imessage` and, for clients built before that,
 * flat as well; `reactions` is the merged reaction list, not the row's legacy fold.
 */
export const messageRead = v.object({
  ...messageDoc.fields,
  reactions: v.array(reaction),
});

export const messageView = v.object({
  ...messageRead.fields,
  attachments: v.array(attachmentView),
  /** A Slack message that starts a thread Comma holds: that thread's conversation. */
  thread: v.optional(v.object({ conversationId: v.id("comma_conversations"), replyCount: v.number() })),
});

/** A message with its reactions, and sender and reaction names read from the identity graph, not the names stored on the row. */
export async function withSenderNames(ctx: QueryCtx, message: CommaMessageDoc, read: ListReader): Promise<Infer<typeof messageRead>> {
  const nameOf = async (address: string) => personName(await read.person(address));
  return {
    ...readMessage(message),
    ...(message.sender ? { sender: { ...message.sender, name: await nameOf(message.sender.address) } } : {}),
    reactions: await Promise.all((await reactionsOf(ctx, message)).map(async (reaction) =>
      ({ ...reaction, senderName: reaction.senderAddress ? await nameOf(reaction.senderAddress) : null }))),
  };
}

export async function withMessageAttachments(ctx: QueryCtx, message: CommaMessageDoc, read = listReader(ctx)) {
  const attachments = await ctx.db
    .query("comma_attachments")
    .withIndex("by_messageGuid", (q) => q.eq("messageGuid", message.guid))
    .filter((q) => q.and(q.eq(q.field("hideAttachment"), false), q.eq(q.field("conversationId"), message.conversationId)))
    .collect();
  return {
    ...await withSenderNames(ctx, message, read),
    attachments: await Promise.all(attachments.map(async (attachment) => ({
      ...attachmentRead(attachment),
      thumbUrl: attachment.thumbStorageId ? await ctx.storage.getUrl(attachment.thumbStorageId) : null,
      originalUrl: attachment.originalStorageId ? await ctx.storage.getUrl(attachment.originalStorageId) : null,
    }))),
  };
}

export async function messagePage(ctx: QueryCtx, conversationId: Id<"comma_conversations">, paginationOpts: PaginationOptions) {
  const result = await ctx.db
    .query("comma_messages")
    .withIndex("by_conversation_date", (q) => q.eq("conversationId", conversationId))
    .order("desc")
    .filter(shownInThread)
    .paginate(paginationOpts);
  const conversation = await ctx.db.get(conversationId);
  const thread = conversation?.slack?.threadTs ? conversation.slack : null;
  const rootGuid = thread ? slack.messageGuid(thread.channel, thread.threadTs!) : null;
  // A thread's root lives in its channel or DM; the thread shows it first, under its replies' last page.
  const root = result.isDone && conversation && rootGuid && !result.page.some((message) => message.guid === rootGuid)
    ? await findMessage(ctx, scopeOf(conversation), rootGuid) : null;
  return { result, conversation, rootGuid, rows: root && !root.retracted ? [...result.page, root] : result.page };
}

/** One page of a conversation's messages, newest first. */
export async function messagesPage(ctx: QueryCtx, id: string, paginationOpts: PaginationOptions) {
  const conversationId = ctx.db.normalizeId("comma_conversations", id);
  if (!conversationId) return { page: [], isDone: true, continueCursor: "" };
  const { result, conversation, rootGuid, rows } = await messagePage(ctx, conversationId, paginationOpts);
  const read = listReader(ctx);
  const page = await Promise.all(rows.map(async (message) => {
    const view = await withMessageAttachments(ctx, message, read);
    if (!message.replyCount || message.guid === rootGuid || !conversation) return view;
    const threadConversation = await findByKey(ctx, scopeOf(conversation),
      slack.conversationKey({ type: "thread", channel: conversation.slack!.channel, threadTs: message.guid.slice(conversation.slack!.channel.length + 1) }));
    return threadConversation ? { ...view, thread: { conversationId: threadConversation._id, replyCount: message.replyCount } } : view;
  }));
  return { ...result, page };
}

/** The messages around, before or after a moment, oldest first. */
export async function messageWindowRows(ctx: QueryCtx, args: { conversationId: string; before?: number; after?: number; around?: number }) {
  if ([args.before, args.after, args.around].filter((value) => value !== undefined).length !== 1) {
    throw new Error("Exactly one of before, after, or around must be provided");
  }
  const conversationId = ctx.db.normalizeId("comma_conversations", args.conversationId);
  if (!conversationId) return [];
  const window = (direction: "before" | "after", timestamp: number, inclusive = false) => ctx.db
    .query("comma_messages")
    .withIndex("by_conversation_date", (q) => {
      const range = q.eq("conversationId", conversationId);
      return direction === "after" ? range.gt("dateCreated", timestamp)
        : inclusive ? range.lte("dateCreated", timestamp) : range.lt("dateCreated", timestamp);
    })
    .order(direction === "before" ? "desc" : "asc")
    .filter(shownInThread)
    .take(40);
  // Reverse the descending index result, preserving its creation-time tie order.
  const rows = args.around !== undefined
    ? await Promise.all([window("before", args.around, true), window("after", args.around)])
      .then(([older, newer]) => [...older.reverse(), ...newer])
    : args.before !== undefined ? (await window("before", args.before)).reverse()
      : await window("after", args.after!);
  const read = listReader(ctx);
  return await Promise.all(rows.map((message) => withMessageAttachments(ctx, message, read)));
}
