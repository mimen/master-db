import type { ChatSummary, ConversationId, StateFilter } from "@shared/types";
import { describe, expect, test } from "bun:test";

import {
  desktopInboxTitle,
  activeChips,
  agentArrivals,
  agentStatusLine,
  checkboxCounts,
  DEFAULT_INBOX_FILTERS,
  DEFAULT_REFINEMENTS,
  deriveInboxModel,
  draftPreview,
  groupByAge,
  includeTalkPeople,
  priorityLevel,
  rowPreview,
  talkLine,
  resetInboxFilters,
  tagsInUse,
  viewName,
  type InboxRow,
  type OpenTalkPerson,
  type RefineContext,
  type Refinements,
  narrowToday,
  parseServiceFilter,
  serviceOptions,
  viewCounts,
  viewShortcut,
  VIEWS,
} from "./inbox-model";
import { talkPersonSubtitle } from "../components/conversations/talk-person-format";
import { computeCounts } from "@shared/chat-state";
import type { TodayPlan } from "./today";

const NOW = new Date(2026, 9, 4, 15, 0).getTime();
const HOUR = 3_600_000;
const cid = (id: string) => id as ConversationId;
const rowLabel = (row: InboxRow, withCount = false): string =>
  row.kind === "chat" ? row.chat.conversationId : row.kind === "talk-person" ? `person:${row.person.personId}` : withCount ? `${row.label}:${row.count}` : row.label;

function makeTalkPerson(overrides: Partial<OpenTalkPerson> = {}): OpenTalkPerson {
  return {
    personId: "person-1" as OpenTalkPerson["personId"],
    displayName: "Erin Williams",
    phone: "+15550109999",
    email: "erin@example.com",
    count: 1,
    why: "Confirm W-9 and payout method",
    bots: ["finance"],
    items: [
      {
        _id: "talk-1" as OpenTalkPerson["items"][number]["_id"],
        bot: "finance",
        itemId: "w9-payout",
        why: "Confirm W-9 and payout method",
      },
    ],
    ...overrides,
  };
}

function makeChat(overrides: Partial<ChatSummary> = {}): ChatSummary {
  return {
    conversationId: cid("chat-1"),
    route: { platform: "imessage" as const, accountId: null, imessage: { chatGuid: "iMessage;-;chat-1" } },
    displayName: "Chat 1",
    kind: "dm", isGroup: false,
    known: true,
    isSpam: false,
    participants: [],
    lastMessage: {
      guid: "message-1",
      text: "Hello",
      dateCreated: 1,
      isFromMe: false,
      senderName: null,
      hasAttachments: false,
    },
    unreadCount: 0,
    firstUnreadAt: null,
    flags: {
      unresponded: false,
      waiting: false,
      unread: false,
      mutedUnresponded: false,
      pinned: false,
    },
    ...overrides,
  };
}

describe("inbox filter defaults", () => {
  test("defaults to the Known lens, not Everyone", () => {
    expect(DEFAULT_INBOX_FILTERS).toEqual({ state: "all", type: "known" });
  });

  test("returns a fresh copy of the default selection when reset", () => {
    const reset = resetInboxFilters();
    expect(reset).toEqual(DEFAULT_INBOX_FILTERS);
    expect(reset).not.toBe(DEFAULT_INBOX_FILTERS);
  });
});

describe("desktopInboxTitle", () => {
  test("names the lens alone while People is at its default, and adds People otherwise", () => {
    expect(desktopInboxTitle({ state: "all", type: "known" })).toBe("All messages");
    expect(desktopInboxTitle({ state: "unresponded", type: "known" })).toBe("To review");
    expect(desktopInboxTitle({ state: "all", type: "unknown" })).toBe("All messages · Unknown");
    expect(desktopInboxTitle({ state: "settled", type: "dm" })).toBe("Settled · One-to-one");
  });
});

describe("deriveInboxModel", () => {
  test("a rebuild keeps the row object of every conversation that did not change", () => {
    const a = makeChat({ conversationId: cid("keep-a") });
    const b = makeChat({ conversationId: cid("keep-b") });
    const filters = { ...DEFAULT_INBOX_FILTERS, state: "all" as const };
    const first = deriveInboxModel([a, b], filters, "").rows;
    const changed = { ...b, unreadCount: 3 };
    const second = deriveInboxModel([a, changed], filters, "").rows;
    const row = (rows: typeof first, id: string) => rows.find((r) => r.kind === "chat" && r.chat.conversationId === id);
    expect(row(second, "keep-a")).toBe(row(first, "keep-a"));
    expect(row(second, "keep-b")).not.toBe(row(first, "keep-b"));
    expect(second.find((r) => r.kind === "section")).toBe(first.find((r) => r.kind === "section"));
  });

  test("the default All view lists every conversation, pinned first", () => {
    const chats = Array.from({ length: 14 }, (_, i) =>
      makeChat({ conversationId: cid(`unread-${i}`), firstUnreadAt: i, flags: { ...makeChat().flags, unread: true } }),
    );
    const pinned = makeChat({ conversationId: cid("pinned"), flags: { ...makeChat().flags, pinned: true } });

    const model = deriveInboxModel([...chats, pinned], DEFAULT_INBOX_FILTERS, "  ");

    expect(model.listChats.map((c) => c.conversationId as string)).toEqual([
      "pinned",
      ...chats.map((c) => c.conversationId as string),
    ]);
    // Index 0 is the age section row, so keyboard indices point past it.
    expect(model.navigationEntries.map((e) => e.index)).toEqual(model.listChats.map((_, i) => i + 1));
      });

  test("hides unknown and spam by default, reveals them under Unknown and Everyone", () => {
    const known = makeChat({ conversationId: cid("known") });
    const unknown = makeChat({ conversationId: cid("unknown"), known: false });
    const spam = makeChat({ conversationId: cid("spam"), isSpam: true });

    expect(deriveInboxModel([known, unknown, spam], DEFAULT_INBOX_FILTERS, "").listChats).toEqual([
      known,
    ]);
    expect(
      deriveInboxModel([known, unknown, spam], { state: "all", type: "unknown" }, "").listChats,
    ).toEqual([unknown, spam]);
    expect(
      deriveInboxModel([known, unknown, spam], { state: "all", type: "all" }, "").listChats,
    ).toEqual([known, unknown, spam]);
  });

  test("search lists name and number matches before conversations that matched only on a message", () => {
    const mentions = makeChat({ conversationId: cid("mentions"), displayName: "Shonna Gillis", lastMessage: { ...makeChat().lastMessage!, dateCreated: 3 } });
    const deep = makeChat({ conversationId: cid("deep"), displayName: "Taylah Luna", lastMessage: { ...makeChat().lastMessage!, dateCreated: 2 } });
    const nick = makeChat({ conversationId: cid("nick"), displayName: "Nick Chase", lastMessage: { ...makeChat().lastMessage!, dateCreated: 1 } });
    const model = deriveInboxModel([mentions, deep, nick], DEFAULT_INBOX_FILTERS, "nick chase", new Set(["mentions", "deep"].map(cid)));
    expect(model.rows.map((r) => rowLabel(r, true))).toEqual([
      "Conversations:1", "nick", "Messages:2", "mentions", "deep",
    ]);
  });

  test("search finds people with only talk items, by name, email, number or topic, from any lens", () => {
    const erin = makeTalkPerson();
    const chat = makeChat({ conversationId: cid("said-erin"), displayName: "Sam Ortiz", lastMessage: { ...makeChat().lastMessage!, text: "Ask Erin" } });
    const search = (query: string, state: "talk" | "all" = "all") =>
      deriveInboxModel([chat], { state, type: "known" }, query, undefined, undefined, undefined, undefined, [erin]).rows.map((r) => rowLabel(r, true));
    const found = ["To talk to:1", "person:person-1"];
    expect(search("erin")).toEqual([...found, "Messages:1", "said-erin"]);
    for (const query of ["Williams", "erin@example", "010-9999", "payout"]) expect(search(query, "talk")).toEqual(found);
    expect(search("nobody")).toEqual([]);
  });

  test("search supersedes the state/type lenses (matches across everything)", () => {
    const groupUnread = makeChat({
      conversationId: cid("group-unread"),
      displayName: "Project group",
      isGroup: true,
      flags: { ...makeChat().flags, unread: true },
    });
    const directUnread = makeChat({
      conversationId: cid("direct-unread"),
      displayName: "Project direct",
      flags: { ...makeChat().flags, unread: true },
    });
    const groupWaiting = makeChat({
      conversationId: cid("group-waiting"),
      displayName: "Project waiting",
      isGroup: true,
      flags: { ...makeChat().flags, waiting: true },
    });

    const model = deriveInboxModel(
      [groupUnread, directUnread, groupWaiting],
      { state: "unread", type: "group" },
      "project",
    );

    // Search is a mode: the unread/group lenses do NOT constrain results.
    expect(model.listChats).toEqual([groupUnread, directUnread, groupWaiting]);
  });

  test("the settled lens lists only conversations with neither triage flag", () => {
    const settled = makeChat({ conversationId: cid("settled") });
    const needsReply = makeChat({
      conversationId: cid("needs-reply"),
      flags: { ...makeChat().flags, unresponded: true },
    });
    const waiting = makeChat({ conversationId: cid("waiting"), flags: { ...makeChat().flags, waiting: true } });
    const empty = makeChat({ conversationId: cid("empty"), lastMessage: null });

    const model = deriveInboxModel(
      [settled, needsReply, waiting, empty],
      { state: "settled", type: "known" },
      "",
    );

    expect(model.listChats).toEqual([settled]);
  });

  test("labels the settled lens beside a type lens", () => {
    const group = makeChat({ conversationId: cid("group"), isGroup: true });

    const model = deriveInboxModel([group], { state: "settled", type: "group" }, "");

    expect(model.listChats).toEqual([group]);
  });

  test("keeps pinned conversations first in filtered views", () => {
    const regular = makeChat({
      conversationId: cid("regular"),
      flags: { ...makeChat().flags, unread: true },
    });
    const pinned = makeChat({
      conversationId: cid("pinned"),
      flags: { ...makeChat().flags, unread: true, pinned: true },
    });

    const model = deriveInboxModel([regular, pinned], { state: "unread", type: "known" }, "");

    expect(model.listChats).toEqual([pinned, regular]);
  });

  test("matches message text searches and labels the results", () => {
    const chat = makeChat({
      conversationId: cid("message-match"),
      displayName: "No name match",
      lastMessage: { ...makeChat().lastMessage!, text: "Need a response about invoices" },
    });

    const model = deriveInboxModel([chat], DEFAULT_INBOX_FILTERS, "invoices");

    expect(model.listChats).toEqual([chat]);
  });
});

const at = (hoursAgo: number) => NOW - hoursAgo * HOUR;
function chatAt(id: string, hoursAgo: number, overrides: Partial<ChatSummary> = {}): ChatSummary {
  return makeChat({ conversationId: cid(id), lastMessage: { ...makeChat().lastMessage!, dateCreated: at(hoursAgo) }, ...overrides });
}
const ctx = (refinements: Partial<Refinements>, scheduled: string[] = []): RefineContext => ({
  refinements: { ...DEFAULT_REFINEMENTS, ...refinements },
  scheduled: new Set(scheduled.map(cid)),
  now: NOW,
});
const needsReply = { ...DEFAULT_INBOX_FILTERS, state: "unresponded" as const };
const replyFlags = { ...makeChat().flags, unresponded: true };

describe("groupByAge", () => {
  test("sections Today, This week and Older with counts, skipping empty ones", () => {
    const rows = groupByAge([chatAt("a", 1), chatAt("b", 30), chatAt("c", 50), chatAt("d", 24 * 20)], NOW);
    expect(rows.map((r) => rowLabel(r, true))).toEqual([
      "Today:1", "a", "This week:2", "b", "c", "Older:1", "d",
    ]);
  });

  test("orders each group pinned, then CRM priority, then newest, without crossing groups", () => {
    const pinned = chatAt("pinned", 40, { flags: { ...makeChat().flags, pinned: true } });
    const priority = chatAt("priority", 35, { crm: { priority: 2 } as ChatSummary["crm"] });
    const rows = groupByAge([chatAt("today", 1), chatAt("newer", 30), priority, pinned], NOW);
    expect(rows.map((r) => rowLabel(r))).toEqual([
      "Today", "today", "This week", "pinned", "priority", "newer",
    ]);
  });

  test("oldest first runs Older to Today and oldest to newest inside each group", () => {
    const rows = groupByAge([chatAt("a", 1), chatAt("b", 30), chatAt("c", 50), chatAt("d", 24 * 20)], NOW, true);
    expect(rows.map((r) => rowLabel(r))).toEqual([
      "Older", "d", "This week", "c", "b", "Today", "a",
    ]);
  });
});

describe("refinements", () => {
  const sms = chatAt("sms", 1, { route: { platform: "imessage" as const, accountId: null, imessage: { chatGuid: "SMS;-;+1555" } }, flags: replyFlags });
  const imsg = chatAt("imsg", 1, { route: { platform: "imessage" as const, accountId: null, imessage: { chatGuid: "iMessage;-;a@b.c" } }, flags: replyFlags, crm: { priority: 1, tags: ["showcase"], is_favorite: true } });
  const old = chatAt("old", 24 * 10, { route: { platform: "imessage" as const, accountId: null, imessage: { chatGuid: "iMessage;-;old" } }, flags: replyFlags, crm: { priority: 4, tags: ["press"] } });
  const settled = chatAt("conv-s", 2, { route: { platform: "imessage" as const, accountId: null, imessage: { chatGuid: "iMessage;-;settled" } } });
  const chats = [sms, imsg, old, settled];
  const guids = (r: Partial<Refinements>, scheduled?: string[]) =>
    deriveInboxModel(chats, needsReply, "", undefined, undefined, ctx(r, scheduled)).listChats.map((c) => c.conversationId);

  test("service, time, priority and tags narrow the lens", () => {
    expect(guids({ service: "imessage:SMS" })).toEqual([sms.conversationId]);
    expect(guids({ service: "imessage:iMessage" })).toEqual([imsg.conversationId, old.conversationId]);
    expect(guids({ service: "imessage" })).toEqual([imsg.conversationId, sms.conversationId, old.conversationId]);
    // Within an age group the lens order holds: CRM P1 ahead of a newer conversation.
    expect(guids({ time: "week" })).toEqual([imsg.conversationId, sms.conversationId]);
    expect(guids({ priority: "high" })).toEqual([imsg.conversationId]);
    expect(guids({ priority: "low" })).toEqual([old.conversationId]);
    expect(guids({ tags: ["press", "showcase"] })).toEqual([imsg.conversationId, old.conversationId]);
  });

  test("only-show boxes all have to hold", () => {
    expect(guids({ only: ["favorites"] })).toEqual([imsg.conversationId]);
    expect(guids({ only: ["favorites", "pinned"] })).toEqual([]);
  });

  test("also-include widens the lens with settled or scheduled conversations", () => {
    expect(guids({})).not.toContain(settled.conversationId);
    expect(guids({ include: ["settled"] })).toContain(settled.conversationId);
    expect(guids({ include: ["scheduled"] }, ["conv-s"])).toContain(settled.conversationId);
    expect(guids({ include: ["scheduled"] }, [])).not.toContain(settled.conversationId);
  });

  test("search ignores refinements", () => {
    const model = deriveInboxModel(chats, needsReply, "hello", undefined, undefined, ctx({ service: "imessage:SMS" }));
    expect(model.listChats).toHaveLength(4);
  });

  test("checkbox counts say what each box would leave", () => {
    const counts = checkboxCounts(chats, needsReply, undefined, ctx({}));
    expect(counts.favorites).toBe(1);
    expect(counts.settled).toBe(4);
    expect(counts.attachments).toBe(0);
  });

  test("tags in use are deduped and sorted", () => {
    expect(tagsInUse(chats)).toEqual(["press", "showcase"]);
  });

  test("priority levels map P1-P2 high, P3 medium, P4-P5 low", () => {
    expect([1, 2, 3, 4, 5, undefined].map(priorityLevel)).toEqual(["high", "high", "medium", "low", "low", null]);
  });
});

describe("activeChips", () => {
  const r: Refinements = { ...DEFAULT_REFINEMENTS, service: "imessage:SMS", time: "week", tags: ["showcase"] };
  const filters = { state: "unresponded" as const, type: "known" as const };

  test("one chip per active value, the People lens off its default included", () => {
    expect(activeChips(filters, r).map((c) => [c.prefix, c.label])).toEqual([
      [undefined, "SMS"], [undefined, "Last 7 days"], ["Tag", "showcase"],
    ]);
    expect(activeChips({ ...filters, type: "unknown" }, DEFAULT_REFINEMENTS).map((c) => c.label)).toEqual(["Unknown"]);
  });

  test("removing a chip clears only its own value", () => {
    const tag = activeChips(filters, r).find((c) => c.key === "tag-showcase")!;
    expect(tag.remove(filters, r).refinements).toEqual({ ...r, tags: [] });
    const people = activeChips({ ...filters, type: "group" }, r)[0]!;
    expect(people.remove({ ...filters, type: "group" }, r).filters.type).toBe("known");
  });

  test("a saved view is named after its chips", () => {
    expect(viewName(filters, r)).toBe("SMS, Last 7 days, Tag showcase");
  });
});

describe("Drafts lens", () => {
  const draft = (updatedAt: number, extra: Partial<NonNullable<ChatSummary["draft"]>> = {}): ChatSummary["draft"] =>
    ({ source: "user", text: "draft", attachmentCount: 0, updatedAt, ...extra });

  test("lists only drafted conversations, newest draft first, without age sections", () => {
    const chats = [
      makeChat({ conversationId: cid("old-draft"), draft: draft(10), lastMessage: { ...makeChat().lastMessage!, dateCreated: NOW } }),
      makeChat({ conversationId: cid("none") }),
      makeChat({ conversationId: cid("new-draft"), draft: draft(20, { source: "agent" }) }),
    ];
    const model = deriveInboxModel(chats, { state: "drafts", type: "all" }, "", undefined, undefined, { refinements: DEFAULT_REFINEMENTS, scheduled: new Set(), now: NOW });
    expect(model.rows.map((row) => rowLabel(row))).toEqual(["new-draft", "old-draft"]);
    const oldest = deriveInboxModel(chats, { state: "drafts", type: "all" }, "", undefined, undefined, { refinements: { ...DEFAULT_REFINEMENTS, oldestFirst: true }, scheduled: new Set(), now: NOW });
    expect(oldest.listChats.map((chat) => chat.conversationId as string)).toEqual(["old-draft", "new-draft"]);
  });

  test("a user draft previews as Draft + text; an agent draft does not override the last message", () => {
    expect(draftPreview({ source: "user", text: "half typed", note: "ignored", attachmentCount: 0, updatedAt: 1 })).toEqual({ label: "Draft", body: "half typed" });
    expect(draftPreview({ source: "user", text: "", attachmentCount: 1, updatedAt: 1 })).toEqual({ label: "Draft", body: "Attachment" });
    expect(draftPreview({ source: "agent", text: "Sounds good!", note: "Whoville WV-105", attachmentCount: 1, updatedAt: 1 })).toBeNull();
  });

  test("rowPreview keeps the last message for an agent draft, falls back cleanly without lastMessage, and formats user drafts", () => {
    const withAgentDraft = makeChat({
      lastMessage: { ...makeChat().lastMessage!, text: "Can you send the final arrival time?" },
      draft: { source: "agent", text: "Doors at 7, we're on at 9:30.", note: "Whoville WV-105", attachmentCount: 1, updatedAt: 1 },
    });
    expect(rowPreview(withAgentDraft)).toEqual({
      agentDraft: true,
      userDraft: null,
      snippet: "Can you send the final arrival time?",
    });

    const userDrafted = makeChat({
      lastMessage: { ...makeChat().lastMessage!, text: "Can you send the final arrival time?" },
      draft: { source: "user", text: "Half typed reply", note: "ignored", attachmentCount: 0, updatedAt: 1 },
    });
    expect(rowPreview(userDrafted)).toEqual({
      agentDraft: false,
      userDraft: { label: "Draft", body: "Half typed reply" },
      snippet: "Draft: Half typed reply",
    });

    const agentDraftNoLastText = makeChat({
      lastMessage: null,
      draft: { source: "agent", text: "Doors at 7, we're on at 9:30.", note: "Whoville WV-105", attachmentCount: 0, updatedAt: 1 },
    });
    expect(rowPreview(agentDraftNoLastText)).toEqual({
      agentDraft: true,
      userDraft: null,
      snippet: "Doors at 7, we're on at 9:30.",
    });

    const agentDraftNoLastAttachment = makeChat({
      lastMessage: null,
      draft: { source: "agent", text: "", note: "Whoville WV-105", attachmentCount: 1, updatedAt: 1 },
    });
    expect(rowPreview(agentDraftNoLastAttachment)).toEqual({
      agentDraft: true,
      userDraft: null,
      snippet: "Attachment",
    });
  });
});

describe("To talk to lens", () => {
  const talk = (due: string | undefined, extra: Partial<NonNullable<ChatSummary["talk"]>> = {}): ChatSummary["talk"] =>
    ({ count: 1, why: "why", bots: ["uw27"], ...(due ? { due } : {}), ...extra });

  test("groups by due against Pacific today, earliest due first, and oldest first reverses within groups", () => {
    // NOW is Oct 4 2026, 15:00 local; the test runner's zone may differ from Pacific, so the days sit well apart.
    const chats = [
      makeChat({ conversationId: cid("undated"), talk: talk(undefined) }),
      makeChat({ conversationId: cid("later"), talk: talk("2026-11-30") }),
      makeChat({ conversationId: cid("late-2"), talk: talk("2026-09-20") }),
      makeChat({ conversationId: cid("week"), talk: talk("2026-10-08") }),
      makeChat({ conversationId: cid("late-1"), talk: talk("2026-09-01") }),
      makeChat({ conversationId: cid("none") }),
    ];
    const rows = (oldestFirst: boolean) => deriveInboxModel(chats, { state: "talk", type: "all" }, "", undefined, undefined,
      { refinements: { ...DEFAULT_REFINEMENTS, oldestFirst }, scheduled: new Set(), now: NOW }).rows.map((row) => rowLabel(row));
    expect(rows(false)).toEqual(["Overdue", "late-1", "late-2", "This week", "week", "Later", "later", "No date", "undated"]);
    expect(rows(true).slice(0, 3)).toEqual(["Overdue", "late-2", "late-1"]);
  });

  test("a row's line is the first why, how many more, and the bot or the bot count", () => {
    expect(talkLine({ count: 1, why: "Paid role", bots: ["uw27"] })).toBe("Paid role · uw27");
    expect(talkLine({ count: 3, why: "Share 10% to 8%", bots: ["uw27", "acc"] })).toBe("Share 10% to 8% · +2 · 2 bots");
  });

  test("merges person-only entries into due buckets alongside conversation-backed talk rows", () => {
    const chats = [
      makeChat({ conversationId: cid("chat-late"), talk: talk("2026-09-20") }),
      makeChat({ conversationId: cid("chat-undated"), talk: talk(undefined) }),
    ];
    const people = [
      makeTalkPerson({ personId: "erin" as OpenTalkPerson["personId"], displayName: "Erin Williams", due: "2026-09-10" }),
      makeTalkPerson({ personId: "nora" as OpenTalkPerson["personId"], displayName: "Nora Park", due: "2026-10-08" }),
      makeTalkPerson({ personId: "sam" as OpenTalkPerson["personId"], displayName: "Sam Ortiz", due: undefined }),
    ];
    const model = deriveInboxModel(
      chats,
      { state: "talk", type: "known" },
      "",
      undefined,
      undefined,
      { refinements: DEFAULT_REFINEMENTS, scheduled: new Set(), now: NOW },
      undefined,
      people,
    );
    expect(model.rows.map((row) => rowLabel(row, true))).toEqual([
      "Overdue:2", "person:erin", "chat-late",
      "This week:1", "person:nora",
      "No date:2", "chat-undated", "person:sam",
    ]);
    // Person-only rows never enter conversation navigationEntries (so j/k never loads a nonexistent conversation).
    expect(model.navigationEntries.map((entry) => entry.chat.conversationId as string)).toEqual(["chat-late", "chat-undated"]);
  });

  test("excludes person-only entries under group/unknown people filters or conversation-only refinements", () => {
    const people = [makeTalkPerson({ personId: "erin" as OpenTalkPerson["personId"], due: "2026-09-10" })];
    const run = (type: "known" | "all" | "dm" | "group" | "unknown", r: Partial<Refinements> = {}) =>
      deriveInboxModel([], { state: "talk", type }, "", undefined, undefined, ctx(r), undefined, people).rows.map((row) => rowLabel(row));
    expect(run("known")).toEqual(["Overdue", "person:erin"]);
    expect(run("all")).toEqual(["Overdue", "person:erin"]);
    expect(run("dm")).toEqual(["Overdue", "person:erin"]);
    expect(run("group")).toEqual([]);
    expect(run("unknown")).toEqual([]);
    expect(run("known", { service: "imessage:SMS" })).toEqual([]);
    expect(includeTalkPeople("known")).toBe(true);
    expect(includeTalkPeople("group")).toBe(false);
  });

  test("talkPersonSubtitle formats phone and email or falls back to No conversation yet", () => {
    expect(talkPersonSubtitle({ phone: "+15550109999", email: "erin@example.com" })).toBe("(555) 010-9999 · erin@example.com");
    expect(talkPersonSubtitle({ phone: "+15550109999" })).toBe("(555) 010-9999");
    expect(talkPersonSubtitle({ email: "erin@example.com" })).toBe("erin@example.com");
    expect(talkPersonSubtitle({})).toBe("No conversation yet");
  });
});

describe("Agents lens", () => {
  type Agent = NonNullable<ChatSummary["agent"]>;
  const agent = (attention: Agent["attention"], activityAt: number, preview?: Agent["preview"]): Agent =>
    ({ attention, chatId: `chat-${attention}-${activityAt}`, title: "Title", openCount: 1, activityAt, ...(preview ? { preview } : {}) });
  const refine: RefineContext = { refinements: DEFAULT_REFINEMENTS, scheduled: new Set(), now: NOW };

  test("groups people by their most urgent chat under Asking you, Failed, Ready, Working, Open, newest activity first", () => {
    const chats = [
      makeChat({ conversationId: cid("open"), agent: agent("open", 50) }),
      makeChat({ conversationId: cid("ready-old"), agent: agent("ready", 10), lastMessage: { ...makeChat().lastMessage!, dateCreated: NOW } }),
      makeChat({ conversationId: cid("none") }),
      makeChat({ conversationId: cid("working"), agent: agent("working", 40) }),
      makeChat({ conversationId: cid("ready-new"), agent: agent("ready", 30) }),
      makeChat({ conversationId: cid("failed"), agent: agent("failed", 5) }),
      makeChat({ conversationId: cid("asking"), agent: agent("needs_you", 1) }),
    ];
    const model = deriveInboxModel(chats, { state: "agents", type: "all" }, "", undefined, undefined, refine);
    expect(model.rows.map((row) => row.kind === "section" ? `${row.label} ${row.count}` : rowLabel(row))).toEqual([
      "Asking you 1", "asking", "Failed 1", "failed", "Ready 2", "ready-new", "ready-old", "Working 1", "working", "Open 1", "open",
    ]);
    expect(model.listChats.map((chat) => chat.conversationId as string)).toEqual(["asking", "failed", "ready-new", "ready-old", "working", "open"]);
  });

  test("search still spans every conversation and groups by match, not attention", () => {
    const chats = [makeChat({ conversationId: cid("riley"), displayName: "Riley Chen", agent: agent("ready", 1) }), makeChat({ conversationId: cid("rita"), displayName: "Rita" })];
    const model = deriveInboxModel(chats, { state: "agents", type: "all" }, "ri", undefined, undefined, refine);
    expect(model.rows.map((row) => rowLabel(row))).toEqual(["Conversations", "riley", "rita"]);
  });

  test("the status line names the state, says Draft ready for a draft, and keeps a working chat to its first thought", () => {
    expect(agentStatusLine(agent("needs_you", 1, { kind: "question", text: "Which load-in time?" }))).toEqual({ word: "Asking you", text: "Which load-in time?" });
    expect(agentStatusLine(agent("ready", 1, { kind: "draft", text: "See you Friday" }))).toEqual({ word: "Draft ready", text: "See you Friday" });
    expect(agentStatusLine(agent("ready", 1, { kind: "reply", text: "Done.\n\n- Two spots" }))).toEqual({ word: "Ready", text: "Done. - Two spots" });
    expect(agentStatusLine(agent("failed", 1, { kind: "error", text: "Timed out." }))).toEqual({ word: "Failed", text: "Timed out." });
    expect(agentStatusLine(agent("working", 1, { kind: "thinking", text: "**Searching the thread**\n\nLooking for venues." }))).toEqual({ word: "Working", text: "Searching the thread" });
    expect(agentStatusLine(agent("working", 1, { kind: "thinking", text: "Reading it now. Then the list." }))).toEqual({ word: "Working", text: "Reading it now." });
    expect(agentStatusLine(agent("open", 1, { kind: "reply", text: "90 minutes." }))).toEqual({ word: null, text: "90 minutes." });
  });
});

describe("agentArrivals", () => {
  const chat = (id: string, overrides: Record<string, unknown> = {}) => ({
    _id: id, conversationId: "c1", title: "T", state: "running", model: "claude-opus-5-6", effort: "high", createdAt: 1, updatedAt: 1, ...overrides,
  }) as never;

  test("the first list only sets the baseline, then a chat that finishes, asks or fails arrives once", () => {
    const first = agentArrivals(null, [chat("a", { state: "waiting_input" }), chat("b")]);
    expect(first.arrivals).toEqual([]);
    const finished = agentArrivals(first.seen, [chat("a", { state: "waiting_input" }), chat("b", { state: "idle", lastTurnEndedAt: 5 })]);
    expect(finished.arrivals.map(({ attention }) => attention)).toEqual(["ready"]);
    expect(agentArrivals(finished.seen, [chat("a", { state: "waiting_input" }), chat("b", { state: "idle", lastTurnEndedAt: 5 })]).arrivals).toEqual([]);
  });

  test("a chat a settle took away that comes back as it left is no arrival; one that comes back asking is", () => {
    const ready = chat("a", { state: "idle", lastTurnEndedAt: 5 });
    const first = agentArrivals(null, [ready]);
    const settled = agentArrivals(first.seen, []);
    expect(agentArrivals(settled.seen, [ready]).arrivals, "Undo of the settle").toEqual([]);
    const asking = agentArrivals(settled.seen, [chat("a", { state: "waiting_input", lastTurnEndedAt: 5 })]);
    expect(asking.arrivals.map(({ attention }) => attention)).toEqual(["needs_you"]);
  });

  test("a new chat that already wants the user arrives; one that is working or seen does not", () => {
    const { arrivals } = agentArrivals(new Map(), [chat("x", { state: "failed", lastTurnEndedAt: 5 }), chat("y"), chat("z", { state: "idle", lastTurnEndedAt: 5, seenAt: 6 })]);
    expect(arrivals.map(({ chat: c, attention }) => `${(c as { _id: string })._id} ${attention}`)).toEqual(["x failed"]);
  });
});

describe("Today lens", () => {
  const refine: RefineContext = { refinements: DEFAULT_REFINEMENTS, scheduled: new Set(), now: NOW };
  const row = (chat: ChatSummary, rank: number | null) => ({ chat, rank, reason: rank === null ? null : `why ${chat.conversationId}` });
  const low = makeChat({ conversationId: cid("low"), displayName: "Low", flags: { ...makeChat().flags, unresponded: true } });
  // Pinned and P1 would lead queueOrder; Today keeps the build's ranks instead.
  const pinned = makeChat({ conversationId: cid("pinned"), displayName: "Pinned", flags: { ...makeChat().flags, unresponded: true, pinned: true }, crm: { priority: 1 } });
  const plan: TodayPlan = {
    mode: "queue", toGo: 2, newSince: 0, settled: 0,
    sections: [
      { key: "group:friday", label: "Friday", detail: "Tonight.", tone: null, foldable: false, rows: [row(low, 1), row(pinned, 2)] },
      { key: "below", label: "Below the line", detail: "Left out.", tone: null, foldable: true, rows: [row(makeChat({ conversationId: cid("folded") }), null)] },
    ],
  };

  test("keeps rank order against pins and CRM priority", () => {
    const model = deriveInboxModel([pinned, low], { state: "today", type: "known" }, "", undefined, undefined, refine, { plan, openFolds: new Set() });
    expect(model.rows.map((r) => (r.kind === "chat" ? `${r.chat.conversationId}#${r.today?.rank}` : rowLabel(r)))).toEqual(["Friday", "low#1", "pinned#2", "Below the line"]);
    expect(model.rows[0]).toMatchObject({ detail: "Tonight.", fold: null });
  });

  test("a folded section renders its header without its chats, so navigation skips them", () => {
    const closed = deriveInboxModel([pinned, low], { state: "today", type: "known" }, "", undefined, undefined, refine, { plan, openFolds: new Set() });
    expect(closed.rows.at(-1)).toMatchObject({ kind: "section", count: 1, fold: { key: "below", open: false } });
    expect(closed.navigationEntries.map((e) => e.chat.conversationId as string)).toEqual(["low", "pinned"]);
    const open = deriveInboxModel([pinned, low], { state: "today", type: "known" }, "", undefined, undefined, refine, { plan, openFolds: new Set(["below"]) });
    expect(open.navigationEntries.map((e) => e.chat.conversationId as string)).toEqual(["low", "pinned", "folded"]);
  });

  test("a Service filter narrows the rows, drops an emptied section, and leaves the plan's counts alone", () => {
    const slack = makeChat({ conversationId: cid("slack"), route: { platform: "slack", accountId: "account-slack" as never, slack: { channel: "D1" } }, flags: { ...makeChat().flags, unresponded: true } });
    const mail = makeChat({ conversationId: cid("mail"), route: { platform: "gmail", accountId: "account-gmail" as never, gmail: { threadId: "t1" } }, flags: { ...makeChat().flags, unresponded: true } });
    const mixed: TodayPlan = {
      ...plan, toGo: 4,
      sections: [{ key: "new", label: "New since", detail: null, tone: "fresh", foldable: false, rows: [row(mail, null), row(slack, null)] }, ...plan.sections],
    };
    const only = (service: Refinements["service"]) => narrowToday(mixed, "known", { ...refine, refinements: { ...DEFAULT_REFINEMENTS, service } });
    expect(only("gmail").sections.map((s) => [s.label, s.rows.map((r) => r.chat.conversationId as string)])).toEqual([["New since", ["mail"]]]);
    expect(only("gmail").toGo).toBe(4);
    expect(only("imessage").sections.map((s) => s.label)).toEqual(["Friday", "Below the line"]);
    expect(only("any")).toBe(mixed);
    const model = deriveInboxModel([], { state: "today", type: "known" }, "", undefined, undefined, refine, { plan: only("slack"), openFolds: new Set() });
    expect(model.listChats.map((c) => c.conversationId as string)).toEqual(["slack"]);
  });

  test("People narrows Today too: One-to-one leaves the groups out", () => {
    const group = makeChat({ conversationId: cid("group"), isGroup: true, kind: "group", flags: { ...makeChat().flags, unresponded: true } });
    const withGroup: TodayPlan = { ...plan, sections: [{ ...plan.sections[0]!, rows: [row(low, 1), row(group, 2)] }] };
    expect(narrowToday(withGroup, "dm", refine).sections[0]?.rows.map((r) => r.chat.conversationId as string)).toEqual(["low"]);
  });

  test("search supersedes the plan", () => {
    const model = deriveInboxModel([pinned, low], { state: "today", type: "known" }, "low", undefined, undefined, refine, { plan, openFolds: new Set() });
    expect(model.rows.map((r) => rowLabel(r))).toEqual(["Conversations", "low"]);
  });
});

describe("service filter", () => {
  test("with only iMessage, the dropdown lists its services under Any service, dotted as they draw", () => {
    for (const present of [["imessage" as const], []]) {
      expect(serviceOptions(present).map((option) => [option.value, option.label, option.badge?.color])).toEqual([
        ["any", "Any service", undefined],
        ["imessage:iMessage", "iMessage", "accent"],
        ["imessage:SMS", "SMS", "sms"],
      ]);
    }
  });

  test("with Slack beside iMessage, each platform heads its services", () => {
    expect(serviceOptions(["slack", "imessage"]).map((option) => option.value)).toEqual(
      ["any", "imessage", "imessage:iMessage", "imessage:SMS", "slack"]);
    expect(parseServiceFilter("slack:Slack")).toBe("slack");
  });

  test("Gmail is offered when mail is present, each option carrying the glyph its rows draw", () => {
    expect(serviceOptions(["imessage", "slack", "gmail"]).map((option) => [option.value, option.label, option.badge?.glyph])).toEqual([
      ["any", "Any service", undefined], ["imessage", "iMessage & SMS", "bubble"], ["imessage:iMessage", "iMessage", "bubble"],
      ["imessage:SMS", "SMS", "bubble"], ["slack", "Slack", "slack"], ["gmail", "Gmail", "mail"],
    ]);
  });

  test("a filter stored before platforms reads as iMessage's service, and anything unknown as any", () => {
    expect(parseServiceFilter("SMS")).toBe("imessage:SMS");
    expect(parseServiceFilter("iMessage")).toBe("imessage:iMessage");
    expect(parseServiceFilter("imessage:SMS")).toBe("imessage:SMS");
    expect(parseServiceFilter("fax")).toBe("any");
    expect(parseServiceFilter(undefined)).toBe("any");
  });

  test("an RCS conversation matches the SMS filter", () => {
    const rcs = chatAt("rcs", 1, { route: { platform: "imessage" as const, accountId: null, imessage: { chatGuid: "RCS;-;+1555" } }, flags: replyFlags });
    const model = deriveInboxModel([rcs], needsReply, "", undefined, undefined, ctx({ service: "imessage:SMS" }));
    expect(model.listChats.map((c) => c.conversationId)).toEqual([rcs.conversationId]);
  });
});

describe("viewCounts", () => {
  test("each view counts under its own People filter, whichever view is on screen", () => {
    const owed = { ...makeChat().flags, unresponded: true };
    const chats = [
      makeChat({ conversationId: cid("known"), flags: owed }),
      makeChat({ conversationId: cid("stranger"), known: false, flags: owed }),
    ];
    const onScreen = computeCounts(chats, "known");
    const tabs = viewCounts(chats, onScreen, 7, (lens) => (lens === "unresponded" ? "all" : "known"));
    expect(tabs.unresponded, "To review remembers Everyone").toBe(2);
    expect(tabs.all, "All keeps Known").toBe(1);
    expect(tabs.today).toBe(7);
  });

  test("adds person-only open talk entries to the To talk to lens count when the People filter allows them", () => {
    const talked = makeChat({ conversationId: cid("talked"), talk: { count: 1, why: "Check in", bots: ["bot"] } });
    const onScreen = computeCounts([talked], "known");
    expect(viewCounts([talked], onScreen, 0, () => "known", 2).talk).toBe(3);
    expect(viewCounts([talked], onScreen, 0, () => "all", 2).talk).toBe(3);
    expect(viewCounts([talked], onScreen, 0, () => "group", 2).talk).toBe(0);
  });
});

describe("VIEWS", () => {
  test("every state is one view, so a new state cannot ship without a place in the navigation", () => {
    const states: StateFilter[] = ["today", "unresponded", "waiting", "unread", "snoozed", "drafts", "talk", "agents", "all", "settled"];
    expect([...VIEWS.map((view) => view.id)].sort()).toEqual([...states].sort());
  });

  test("⌘N follows table order", () => {
    expect(VIEWS.map((view) => view.label)).toEqual(["Today", "To review", "Waiting", "Unread", "Snoozed", "Drafts", "To talk to", "Agents", "All", "Settled"]);
    expect(viewShortcut("all")).toBe("⌘9");
    expect(viewShortcut("settled")).toBeUndefined();
    expect(viewShortcut("snoozed")).toBe("⌘5");
  });
});
