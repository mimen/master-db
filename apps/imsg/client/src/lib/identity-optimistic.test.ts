import { describe, expect, test } from "bun:test";
import { getFunctionName, type FunctionReturnType } from "convex/server";
import type { ConversationId } from "@shared/types";

import type { commaApi } from "./convex-api";
import type { ChatCrm, ContactListRow, WhoIsResult } from "./identity";
import { fallbackWhoIsFromContact, identityOptimistic } from "./identity-optimistic";

type ConvRow = FunctionReturnType<typeof commaApi.listConversations>["page"][number];

const ALEX_ID = "person-alex";
const DUP_ID = "person-alex-2";
const DM_ID = "conv-alex" as ConversationId;
const GROUP_ID = "conv-group" as ConversationId;

function makeStoreHarness() {
  let committed = {
    people: [
      {
        _id: ALEX_ID,
        display_name: "Alex Rivera",
        first_name: "Alex",
        last_name: "Rivera",
        organization: "Night Shift",
        is_favorite: false,
        priority: undefined as number | undefined,
        tags: ["promoter"],
        events: [{ id: "evt-1", name: "Umbrella Weekend", linkId: "link-1" }],
        normalized_phones: ["+16195550101"],
        normalized_emails: ["alex@example.com"],
        message_count: 10,
      },
      {
        _id: DUP_ID,
        display_name: "Alex Rivera",
        first_name: "Alex",
        normalized_phones: ["+16195550199"],
        normalized_emails: [],
        tags: ["vip"],
        message_count: 4,
      },
    ] as ContactListRow[],
    whoIs: new Map<string, WhoIsResult>([
      ["+16195550101", {
        found: true,
        normalized: "+16195550101",
        person: {
          _id: ALEX_ID,
          display_name: "Alex Rivera",
          first_name: "Alex",
          last_name: "Rivera",
          organization: "Night Shift",
          is_favorite: false,
          normalized_phones: ["+16195550101"],
          normalized_emails: ["alex@example.com"],
          identity_count: 2,
          message_count: 10,
          is_self: false,
        },
        tags: ["promoter"],
        events: [{ id: "evt-1", name: "Umbrella Weekend", linkId: "link-1" }],
        identities: [
          { kind: "phone", source: "apple_contact", value: "+16195550101", normalized: "+16195550101", chat_count: 1 },
        ],
      }],
      ["+16195559999", { found: false, normalized: "+16195559999" }],
    ]),
    tags: [{ tag: "promoter", count: 1 }, { tag: "vip", count: 1 }] as Array<{ tag: string; count: number }>,
    chatCrm: { [GROUP_ID]: { is_favorite: false, tags: ["launch"], events: [] } } as Record<string, ChatCrm>,
    conversations: [
      {
        _id: DM_ID,
        primaryChatGuid: "iMessage;-;+16195550101",
        displayName: "Alex Rivera",
        participants: [{ address: "+16195550101", name: "Alex Rivera" }],
        crm: { tags: ["promoter"] },
      },
      {
        _id: GROUP_ID,
        primaryChatGuid: "iMessage;+;crew",
        displayName: "Crew",
        isGroup: true,
        participants: [{ address: "+16195550101" }, { address: "+16195550102" }],
        crm: { is_favorite: false, tags: ["launch"] },
      },
    ] as ConvRow[],
  };

  let shown = structuredClone(committed);
  type Ref = Parameters<typeof getFunctionName>[0];

  const store = {
    getQuery: (ref: Ref) => {
      const name = getFunctionName(ref);
      if (name === "identity/queries:listPeople") return shown.people;
      if (name === "identity/queries:listTags") return shown.tags;
      return undefined;
    },
    getAllQueries: (ref: Ref) => {
      const name = getFunctionName(ref);
      if (name === "identity/queries:whoIs") {
        return [...shown.whoIs.entries()].map(([handle, value]) => ({ args: { handle }, value }));
      }
      if (name === "identity/queries:chatCrm") {
        return [{ args: { conversationIds: [GROUP_ID] }, value: shown.chatCrm }];
      }
      if (name === "comma/queries:listConversations") {
        return [{ args: { paginationOpts: { numItems: 50, cursor: null } }, value: { page: shown.conversations, isDone: true, continueCursor: "" } }];
      }
      return [];
    },
    setQuery: (ref: Ref, args: Record<string, unknown>, value: unknown) => {
      const name = getFunctionName(ref);
      if (name === "identity/queries:listPeople") shown.people = value as ContactListRow[];
      if (name === "identity/queries:listTags") shown.tags = value as Array<{ tag: string; count: number }>;
      if (name === "identity/queries:whoIs") shown.whoIs.set(args.handle as string, value as WhoIsResult);
      if (name === "identity/queries:chatCrm") shown.chatCrm = value as Record<string, ChatCrm>;
      if (name === "comma/queries:listConversations") shown.conversations = (value as { page: ConvRow[] }).page;
    },
  };

  async function runDelayed<Args>(updater: (s: never, a: Args) => void, args: Args, shouldFail: boolean): Promise<void> {
    let settle!: { resolve: () => void; reject: (err: Error) => void };
    const gate = new Promise<void>((resolve, reject) => { settle = { resolve, reject }; });
    updater(store as never, args);
    const pending = gate.then(
      () => { committed = structuredClone(shown); },
      (err) => { shown = structuredClone(committed); throw err; },
    );
    if (shouldFail) settle.reject(new Error("server refused"));
    else settle.resolve();
    await pending;
  }

  return { get shown() { return shown; }, store, runDelayed };
}

describe("identityOptimistic", () => {
  test("person favorite, priority, tags, notes, rename, primary handle, and addHandle update immediately and roll back on refusal", async () => {
    const h = makeStoreHarness();

    // Delayed rename patches whoIs, listPeople, and the 1:1 DM displayName.
    identityOptimistic.renamePerson(h.store as never, { personId: ALEX_ID, first_name: "Alexander", last_name: "Rivera", organization: "AUF" });
    expect(h.shown.people.find((p) => p._id === ALEX_ID)?.display_name).toBe("Alexander Rivera");
    expect(h.shown.conversations[0]?.displayName).toBe("Alexander Rivera");

    // Refused favorite rolls back across whoIs, listPeople, and DM crm.
    const hFav = makeStoreHarness();
    await expect(hFav.runDelayed(identityOptimistic.setFavorite, { personId: ALEX_ID, is_favorite: true }, true)).rejects.toThrow("server refused");
    expect(hFav.shown.people.find((p) => p._id === ALEX_ID)?.is_favorite).toBe(false);
    expect(hFav.shown.conversations[0]?.crm?.is_favorite).toBeUndefined();

    // Priority, tags, notes, primary handle, and addHandle.
    identityOptimistic.setPriority(h.store as never, { personId: ALEX_ID, priority: 2 });
    expect(h.shown.conversations[0]?.crm?.priority).toBe(2);

    identityOptimistic.addTag(h.store as never, { personId: ALEX_ID, tag: "Design" });
    expect(h.shown.people.find((p) => p._id === ALEX_ID)?.tags).toEqual(["design", "promoter"]);
    expect(h.shown.tags.find((t) => t.tag === "design")?.count).toBe(1);

    identityOptimistic.removeTag(h.store as never, { personId: ALEX_ID, tag: "design" });
    expect(h.shown.people.find((p) => p._id === ALEX_ID)?.tags).toEqual(["promoter"]);
    expect(h.shown.tags.find((t) => t.tag === "design")).toBeUndefined();

    identityOptimistic.setNotes(h.store as never, { personId: ALEX_ID, notes: "Prefers mornings" });
    const alexWho = h.shown.whoIs.get("+16195550101");
    expect(alexWho?.found && alexWho.person.notes).toBe("Prefers mornings");

    identityOptimistic.setPrimaryHandle(h.store as never, { personId: ALEX_ID, handle: "alex@example.com" });
    expect(h.shown.people.find((p) => p._id === ALEX_ID)?.primary_handle).toBe("alex@example.com");

    identityOptimistic.addHandle(h.store as never, { personId: ALEX_ID, handle: "(619) 555-9999" });
    expect(h.shown.people.find((p) => p._id === ALEX_ID)?.normalized_phones).toContain("+16195559999");
    expect(h.shown.whoIs.get("+16195559999")?.found).toBe(true);
  });

  test("createPerson, mergePeople, and markNotDuplicate update lists immediately and roll back on refusal", async () => {
    const h = makeStoreHarness();
    identityOptimistic.createPerson(h.store as never, { handle: "+16195559999", first_name: "New", last_name: "Friend" });
    expect(h.shown.whoIs.get("+16195559999")?.found).toBe(true);
    expect(h.shown.people.some((p) => p.display_name === "New Friend")).toBe(true);

    const hMerge = makeStoreHarness();
    identityOptimistic.mergePeople(hMerge.store as never, { keepId: ALEX_ID, mergeId: DUP_ID });
    expect(hMerge.shown.people.map((p) => p._id)).toEqual([ALEX_ID]);
    expect(hMerge.shown.people[0]?.normalized_phones).toEqual(["+16195550101", "+16195550199"]);
    expect(hMerge.shown.people[0]?.tags).toEqual(["promoter", "vip"]);

    const hRefuse = makeStoreHarness();
    await expect(hRefuse.runDelayed(identityOptimistic.markNotDuplicate, { personId: ALEX_ID, otherId: DUP_ID }, true)).rejects.toThrow("server refused");
    expect(hRefuse.shown.people[0]?.not_duplicate_of).toBeUndefined();
  });

  test("group CRM and event link/unlink update immediately and roll back on refusal", async () => {
    const h = makeStoreHarness();
    identityOptimistic.setChatFavorite(h.store as never, { conversationId: GROUP_ID, is_favorite: true });
    expect(h.shown.chatCrm[GROUP_ID]?.is_favorite).toBe(true);
    expect(h.shown.conversations[1]?.crm?.is_favorite).toBe(true);

    identityOptimistic.setChatPriority(h.store as never, { conversationId: GROUP_ID, priority: 1 });
    expect(h.shown.chatCrm[GROUP_ID]?.priority).toBe(1);

    identityOptimistic.addChatTag(h.store as never, { conversationId: GROUP_ID, tag: "urgent" });
    expect(h.shown.chatCrm[GROUP_ID]?.tags).toEqual(["launch", "urgent"]);

    identityOptimistic.linkEvent(h.store as never, { conversationId: GROUP_ID, airtable_event_id: "evt-9", event_name: "Autumn Fest" });
    expect(h.shown.chatCrm[GROUP_ID]?.events.map((e) => e.name)).toEqual(["Autumn Fest"]);

    await expect(h.runDelayed(identityOptimistic.unlinkEvent, { linkId: "link-1" }, true)).rejects.toThrow("server refused");
    expect(h.shown.people[0]?.events?.map((e) => e.linkId)).toEqual(["link-1"]);
  });

  test("a deliberate display_name override survives an edit to the organization or to one of the names", () => {
    const h = makeStoreHarness();
    const alex = h.shown.people.find((p) => p._id === ALEX_ID)!;
    alex.display_name = "DJ Alex";
    const who = h.shown.whoIs.get("+16195550101");
    if (who?.found) who.person.display_name = "DJ Alex";

    identityOptimistic.renamePerson(h.store as never, { personId: ALEX_ID, organization: "AUF" });
    expect(h.shown.people.find((p) => p._id === ALEX_ID)?.display_name).toBe("DJ Alex");
    expect(h.shown.people.find((p) => p._id === ALEX_ID)?.organization).toBe("AUF");
    const whoAfter = h.shown.whoIs.get("+16195550101");
    expect(whoAfter?.found && whoAfter.person.display_name).toBe("DJ Alex");

    // The person page sends the override along with a changed name. Without it the server rebuilds the name from first
    // and last, which is how fixing a last name used to turn "DJ Alex" into "Alex Rivera" for good.
    identityOptimistic.renamePerson(h.store as never, { personId: ALEX_ID, first_name: "Lex", display_name: "DJ Alex" });
    expect(h.shown.people.find((p) => p._id === ALEX_ID)).toMatchObject({ display_name: "DJ Alex", first_name: "Lex", last_name: "Rivera" });
  });

  test("a person with only a display name is renamed by filling in first and last", () => {
    const h = makeStoreHarness();
    const alex = h.shown.people.find((p) => p._id === ALEX_ID)!;
    Object.assign(alex, { display_name: "DJ Alex", first_name: undefined, last_name: undefined });
    identityOptimistic.renamePerson(h.store as never, { personId: ALEX_ID, first_name: "Alex", last_name: "Rivera" });
    expect(h.shown.people.find((p) => p._id === ALEX_ID)?.display_name).toBe("Alex Rivera");
  });

  test("fallbackWhoIsFromContact paints cached contact details before live whoIs answers", () => {
    const h = makeStoreHarness();
    const fallback = fallbackWhoIsFromContact("+16195550101", h.shown.people[0]);
    expect(fallback?.found).toBe(true);
    if (fallback?.found) {
      expect(fallback.person.display_name).toBe("Alex Rivera");
      expect(fallback.tags).toEqual(["promoter"]);
      expect(fallback.events).toHaveLength(1);
    }
  });
});
