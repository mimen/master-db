import { attentionOf } from "../../../shared/platform-profile";

import type { ConversationView as Row } from "../../../../../convex/comma/conversationView";

function patchFlags(flags: Row["flags"], patch: Partial<Record<"unresponded" | "waiting" | "unread" | "mutedUnresponded" | "pinned", boolean>>): Row["flags"] {
  const next: NonNullable<Row["flags"]> = { ...(flags ?? {}) };
  for (const [key, value] of Object.entries(patch) as [keyof NonNullable<Row["flags"]>, boolean | undefined][]) {
    if (value === true) next[key] = true;
    else if (value === false) delete next[key];
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

/** What each write does to a listed conversation, the way Convex will derive it. */
export const rowAfter = {
  settle: (row: Row, anchor: string | undefined): Row => {
    if (!row.lastMessage || (anchor !== undefined && anchor !== row.lastMessage.guid)) return row;
    const flags = patchFlags(row.flags, { unresponded: false, waiting: false });
    const keepFollowUp = row.later?.followUp && !row.later.followUp.due ? row.later.followUp : undefined;
    const { flags: _prev, later: _later, ...rest } = row;
    return {
      ...rest,
      ...(flags ? { flags } : {}),
      ...(keepFollowUp ? { later: { followUp: keepFollowUp } } : {}),
    };
  },
  unsettle: (row: Row): Row => {
    if (!row.lastMessage) return row;
    const attention = attentionOf(
      {
        platform: row.platform ?? "imessage",
        kind: row.kind ?? "dm",
        following: row.slack?.following,
        participants: row.participants.map((p) => ({ address: p.address })),
      },
      { isFromMe: row.lastMessage.isFromMe ?? false, mentionsMe: row.lastMessage.mentionsMe },
    );
    const flags = patchFlags(row.flags, { unresponded: attention === "needsYou", waiting: attention === "waiting" });
    const { flags: _prev, ...rest } = row;
    return flags ? { ...rest, flags } : rest;
  },
  pin: (row: Row, pinned: boolean): Row => {
    const flags = patchFlags(row.flags, { pinned });
    const { flags: _prev, ...rest } = row;
    return flags ? { ...rest, flags } : rest;
  },
  markUnread: (row: Row): Row => ({ ...row, flags: patchFlags(row.flags, { unread: true }) }),
  snooze: (row: Row, until: number): Row => {
    const flags = patchFlags(row.flags, { unresponded: false, waiting: false, unread: false });
    const { flags: _prev, unreadCount: _unreadCount, unread: _unread, ...rest } = row;
    return {
      ...rest,
      ...(flags ? { flags } : {}),
      later: { ...(row.later?.followUp ? { followUp: row.later.followUp } : {}), snoozedUntil: until },
    };
  },
  unsnooze: (row: Row): Row => {
    if (row.later?.snoozedUntil === undefined) return row;
    const { later: _prevLater, ...withoutLater } = row;
    const base: Row = row.later.followUp
      ? { ...withoutLater, later: { followUp: row.later.followUp } }
      : withoutLater;
    return rowAfter.unsettle(base);
  },
  followUp: (row: Row, at: number): Row => {
    if (!row.lastMessage?.isFromMe) return row;
    return {
      ...row,
      later: { ...(row.later ?? {}), followUp: { at, since: row.lastMessage.dateCreated, due: false } },
    };
  },
  clearFollowUp: (row: Row): Row => {
    if (!row.later?.followUp) return row;
    const { later, ...rest } = row;
    const { followUp: _removed, ...remaining } = later;
    return Object.keys(remaining).length > 0 ? { ...rest, later: remaining } : rest;
  },
  read: (row: Row, at: number): Row => {
    const lastMessageAt = row.lastMessage?.dateCreated ?? 0;
    const unreadCount = at >= lastMessageAt ? 0 : (row.unreadCount ?? 0);
    const flags = patchFlags(row.flags, { unread: unreadCount > 0 });
    const { flags: _prev, unreadCount: _prevCount, unread: _prevUnread, ...rest } = row;
    return {
      ...rest,
      ...(unreadCount > 0 ? { unreadCount, ...(row.unread ? { unread: row.unread } : {}) } : {}),
      ...(flags ? { flags } : {}),
    };
  },
};
