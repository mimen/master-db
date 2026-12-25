import { expect, test } from "bun:test";
import { BaseConvexClient, type OptimisticUpdate } from "convex/browser";
import { getFunctionName, makeFunctionReference, type FunctionReference, type FunctionReturnType } from "convex/server";
import type { Value } from "convex/values";

import { optimistic } from "./conversation-state";
import { commaApi, todayApi, triageApi } from "./convex-api";
import type { ContactListRow } from "./identity";
import { identityOptimistic } from "./identity-optimistic";
import { rowAfter } from "./row-after";
import { syncServer } from "./sync-server.fixture";

type Row = FunctionReturnType<typeof commaApi.listConversations>["page"][number];

const row = (id: string, more: Partial<Row> = {}): Row => ({
  _id: id as Row["_id"], primaryChatGuid: `iMessage;-;${id}`, displayName: id, participants: [{ address: `${id}@example.com` }], unreadCount: 2,
  lastMessage: { guid: `last-${id}`, text: "hi", dateCreated: 100 }, flags: { unresponded: true, unread: true }, ...more,
});
const email = (id: string, dateCreated: number, more: Partial<Row> = {}): Row =>
  row(id, { platform: "gmail", lastMessage: { guid: `last-${id}`, text: "hi", dateCreated }, ...more });

interface Held {
  chats: Row[][];
  mail: Row[][];
  detail: Row | null;
  cleared: { conversationId: string; at: number }[];
  people: ContactListRow[];
}

/** Convex's own client over a made-up server, with every page of both lists open, as the screens hold them. */
async function open(start: Partial<Held>) {
  const held: Held = { chats: [], mail: [], detail: null, cleared: [], people: [], ...start };
  let drafts = 0;
  let write: (args: Record<string, unknown>) => void = () => undefined;
  const server = syncServer((name, args) => {
    const pageOf = (pages: Row[][]) => {
      const at = Number((args.paginationOpts as { cursor: string | null }).cursor ?? 0);
      return { page: pages[at], isDone: at === pages.length - 1, continueCursor: String(at + 1) };
    };
    switch (name) {
      case "comma/queries:listConversations": return pageOf(held.chats);
      case "comma/queries:listEmailThreads": return pageOf(held.mail);
      case "comma/queries:getConversation": return held.detail;
      case "comma/today:get": return { cleared: held.cleared };
      case "identity/queries:listPeople": return held.people;
      default: return drafts;
    }
  }, (_name, args) => { write(args); return null; });

  const changed: string[] = [];
  const names = new Map<string, string>();
  const read = new Map<string, () => Value | undefined>();
  const client = new BaseConvexClient("https://example-123.convex.cloud", (tokens) => { changed.push(...tokens.map((token) => names.get(token) ?? token)); },
    { webSocketConstructor: server.Socket, unsavedChangesWarning: false, logger: false });
  const follow = (name: string, ref: FunctionReference<"query">, args: Record<string, Value> = {}) => {
    names.set(client.subscribe(getFunctionName(ref), args).queryToken, name);
    read.set(name, () => client.localQueryResult(getFunctionName(ref), args));
  };
  const followPages = (name: string, ref: FunctionReference<"query">, pages: Row[][], id: number) => pages.forEach((_page, at) =>
    follow(`${name} ${at}`, ref, { paginationOpts: { numItems: 50, cursor: at === 0 ? null : String(at), id } }));
  followPages("chats", commaApi.listConversations, held.chats, 1);
  // Mail and Today each read the email threads for themselves.
  followPages("mail", commaApi.listEmailThreads, held.mail, 2);
  followPages("today's mail", commaApi.listEmailThreads, held.mail.slice(0, 1), 3);
  if (held.detail) follow("detail", commaApi.getConversation, { conversationId: held.detail._id });
  follow("today", todayApi.get);
  follow("people", makeFunctionReference<"query">("identity/queries:listPeople"));
  follow("drafts", commaApi.listDrafts);
  for (let still = 0; still < 3; still++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (await server.deliver()) still = -1;
  }

  return {
    held, deliver: server.deliver,
    /** Something changes on the server that neither list shows. */
    saveDraft: () => { drafts++; server.push(); },
    onWrite: (run: typeof write) => { write = run; },
    write: <Args extends Record<string, Value>>(ref: FunctionReference<"mutation">, args: Args, optimisticUpdate: OptimisticUpdate<Args>): Promise<unknown> =>
      client.mutation(getFunctionName(ref), args, { optimisticUpdate }),
    /** What Convex says has changed while `run` runs. */
    changes: async (run: () => unknown): Promise<string[]> => {
      changed.length = 0;
      await run();
      return [...new Set(changed)].sort();
    },
    page: (name: string) => (read.get(name)!() as unknown as { page: Row[] }).page,
    cleared: () => (read.get("today")!() as unknown as Pick<Held, "cleared">).cleared,
  };
}

const unread = (rows: Row[]) => rows.filter((one) => one.flags?.unread).map((one) => one._id as string);
const markRead = (app: Awaited<ReturnType<typeof open>>, conversationId: string) =>
  app.write(triageApi.markRead, { conversationId, at: 100 }, optimistic.read as OptimisticUpdate<{ conversationId: string; at: number }>);

test("while a read is on its way, a message about something else leaves every page without the conversation alone", async () => {
  const app = await open({ chats: [[row("a")], [row("b")], [row("c")]], mail: [[email("m", 100)], [email("n", 50)]] });
  app.onWrite(() => { app.held.chats[1] = app.held.chats[1]!.map((one) => rowAfter.read(one, 100)); });
  app.saveDraft();
  let sent: Promise<unknown> | undefined;
  const atThePress = await app.changes(() => { sent = markRead(app, "b"); });
  const withTheDraft = await app.changes(() => app.deliver(1));
  expect(unread(app.page("chats 1")), "still read here").toEqual([]);
  const withItsAnswer = await app.changes(() => app.deliver());
  expect({ atThePress, withTheDraft, withItsAnswer }).toEqual({ atThePress: ["chats 1"], withTheDraft: ["chats 1", "drafts"], withItsAnswer: ["chats 1"] });
  await sent;
  expect(unread(app.page("chats 1"))).toEqual([]);
});

test.each([0, 1, 2])("a read shows at once on page %i", async (at) => {
  const chats = [[row("a"), row("b")], [row("c"), row("d")], [row("e"), row("f")]];
  const app = await open({ chats });
  const [first, second] = chats[at]!;
  void markRead(app, second!._id);
  expect(chats.map((_page, index) => unread(app.page(`chats ${index}`)))).toEqual(chats.map((page, index) => index === at ? [first!._id] : page.map((one) => one._id)));
});

test("a conversation that is on two pages for a moment is read on both", async () => {
  const app = await open({ chats: [[row("a"), row("b")], [row("b"), row("c")], [row("d")]] });
  expect(await app.changes(() => { void markRead(app, "b"); })).toEqual(["chats 0", "chats 1"]);
  expect([unread(app.page("chats 0")), unread(app.page("chats 1"))]).toEqual([["a"], ["c"]]);
});

test("a refused read puts the row back as the server has it", async () => {
  const app = await open({ chats: [[row("a")], [row("b")]] });
  app.onWrite(() => { throw new Error("refused"); });
  const sent = markRead(app, "b").then(() => null, (error: unknown) => error);
  expect(unread(app.page("chats 1"))).toEqual([]);
  expect(await app.changes(() => app.deliver())).toEqual(["chats 1"]);
  expect(await sent).toBeInstanceOf(Error);
  expect(app.page("chats 1")).toEqual(app.held.chats[1]!);
});

test("an un-settle puts an archived email back on the first page of each list, and out of today's clear log", async () => {
  const old = email("old", 200, { flags: undefined });
  const app = await open({ chats: [[row("a")]], mail: [[email("m", 300)], [email("n", 50)]], detail: old, cleared: [{ conversationId: "old", at: 5 }, { conversationId: "a", at: 6 }] });
  const unsettle = () => app.write(triageApi.unsettle, { conversationId: "old" }, optimistic.unsettle as OptimisticUpdate<{ conversationId: string }>);
  expect(await app.changes(() => { void unsettle(); })).toEqual(["detail", "mail 0", "today", "today's mail 0"]);
  for (const list of ["mail 0", "today's mail 0"]) expect(app.page(list).map((one) => one._id as string)).toEqual(["m", "old"]);
  expect(app.page("mail 0")[1]!.flags).toEqual({ unresponded: true });
  expect(app.cleared()).toEqual([{ conversationId: "a", at: 6 }]);
});

test("a change to a person leaves every page without their conversation alone", async () => {
  const people: ContactListRow[] = [{ _id: "person", display_name: "Alex", normalized_phones: ["+16195550101"], normalized_emails: [], message_count: 1 }];
  const app = await open({ chats: [[row("a")], [row("b", { participants: [{ address: "+16195550101" }] })]], people });
  const favorite = () => app.write(makeFunctionReference<"mutation">("identity/mutations:setFavorite"), { personId: "person", is_favorite: true }, identityOptimistic.setFavorite);
  expect(await app.changes(() => { void favorite(); })).toEqual(["chats 1", "people"]);
  expect(app.page("chats 1")[0]!.crm?.is_favorite).toBe(true);
  const tag = () => app.write(makeFunctionReference<"mutation">("identity/mutations:addChatTag"), { conversationId: "a", tag: "Venue" }, identityOptimistic.addChatTag as OptimisticUpdate<{ conversationId: string; tag: string }>);
  expect(await app.changes(() => { void tag(); })).toEqual(["chats 0"]);
  expect(app.page("chats 0")[0]!.crm?.tags).toEqual(["venue"]);
});
