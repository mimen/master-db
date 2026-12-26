import { expect, test } from "bun:test";
import { SHARDS } from "../../../../../convex/comma/followed";
import { createDeviceCopy } from "./index";
import { Lines } from "./lines";
import { Table, type LocalTable, type Row, type RowSource } from "./local-db";

const row = (id: string, more: Record<string, unknown> = {}): Row => ({ _id: id, _creationTime: 1, ...more });

/** A few tables, and a line that reads a person by handle, their tags and their photo's address, as the real one does. */
function world() {
  const tables = new Map<string, Table>();
  const urls = new Map<string, string>();
  const at = (table: string) => tables.get(table) ?? tables.set(table, new Table()).get(table)!;
  const source: RowSource = {
    get: async (table, id) => at(table).rows.get(id) ?? null,
    find: async (table, index, fields, fixed) => at(table).find(index, fields, fixed),
    has: (table, id) => at(table).rows.has(id),
    url: (id) => urls.get(id) ?? null,
  };
  const lines = new Lines();
  let made = 0;
  const line = () => lines.get("c", source, async (read) => {
    made++;
    const [identity] = await read.find("identities", "by_normalized", ["normalized"], ["+1"]);
    const person = identity ? await read.get("people", String(identity.person_id)) : null;
    if (!person) return "nobody";
    const tags = await read.find("tags", "by_person", ["person_id"], [person._id]);
    return [person.name, read.url("photo"), ...tags.map((tag) => tag.tag)].join(" ");
  });
  return {
    lines, line, made: () => made,
    /** As the copy does it: told and changed in one step. */
    set: (table: LocalTable, id: string, next: Row | null) => {
      lines.changed(id, table, at(table).rows.get(id), next);
      if (next) at(table).put(next); else at(table).remove(id);
    },
    address: (id: string, url: string) => { lines.changed(id, null); urls.set(id, url); },
  };
}

test("a line is made again when a row, a lookup or an address it read changes, and not for anything else", async () => {
  const w = world();
  expect(await w.line()).toBe("nobody");
  w.set("people", "ann", row("ann", { name: "Ann" }));
  w.set("identities", "i0", row("i0", { normalized: "+2", person_id: "ann" }));
  w.set("tags", "t0", row("t0", { person_id: "bob", tag: "other" }));
  expect(await w.line()).toBe("nobody");
  expect(w.made(), "none of that was read").toBe(1);

  w.set("identities", "i1", row("i1", { normalized: "+1", person_id: "ann" }));
  expect(await w.line(), "a lookup that had found nothing").toBe("Ann ");
  w.set("tags", "t1", row("t1", { person_id: "ann", tag: "vip" }));
  expect(await w.line()).toBe("Ann  vip");
  w.address("photo", "https://a");
  expect(await w.line(), "an address").toBe("Ann https://a vip");
  w.set("people", "ann", row("ann", { name: "Anne" }));
  expect(await w.line(), "a row").toBe("Anne https://a vip");
  w.set("tags", "t1", row("t1", { person_id: "bob", tag: "vip" }));
  expect(await w.line(), "a row that left a lookup").toBe("Anne https://a");
  w.set("identities", "i1", null);
  expect(await w.line(), "a row that is gone").toBe("nobody");
  const { made } = w;
  const before = made();
  await w.line();
  expect(made()).toBe(before);
});

test("a line that was being made while something it had read changed is not kept", async () => {
  const w = world();
  w.set("people", "ann", row("ann", { name: "Ann" }));
  w.set("identities", "i1", row("i1", { normalized: "+1", person_id: "ann" }));
  const during = w.line();
  w.set("identities", "i1", null);
  await during;
  expect(await w.line()).toBe("nobody");
  expect(w.made()).toBe(2);
});

test("a line that could not be made is tried again", async () => {
  const lines = new Lines();
  const source = {} as RowSource;
  await expect(lines.get("c", source, async () => { throw new Error("no"); })).rejects.toThrow("no");
  await Promise.resolve();
  expect(await lines.get("c", source, async () => "yes")).toBe("yes");
});

test("a new address of a file that came with one group's change shows in every group that uses the file", async () => {
  const group = (i: number, name: string) => ({
    _id: `g${i}`, _creationTime: i, platform: "imessage", conversationKey: `g:${i}`, chatGuids: [`iMessage;+;${i}`], displayName: name, kind: "group", isGroup: true, participants: [],
    lastMessageAt: i, lastMessage: { guid: `m${i}`, text: "hi", dateCreated: i, isFromMe: true, hasAttachments: false }, isSpam: false, hasGroupPhoto: true, groupPhotoStorageId: "file", updatedAt: 1,
  });
  const place = (n: number) => [n, ...Array<number>(SHARDS - 1).fill(0)];
  let tell: (value: unknown) => void = () => undefined;
  const said = (n: number, rows: unknown[], urls: Record<string, string>) => ({ version: 1, place: place(n), rows, urls, more: false, refill: false });
  const stored = new Map<string, Uint8Array>();
  const copy = createDeviceCopy({
    server: {
      query: async (name, args) => name === "comma/copy:fill"
        ? { rows: args.table === "comma_conversations" ? [group(1, "One"), group(2, "Two")] : [], urls: { file: "https://old" }, cursor: "", done: true } : said(0, [], {}),
      watch: (_name, _args, onValue) => { tell = onValue; return () => undefined; },
      mutate: async () => null, connected: () => true, onConnection: () => () => undefined,
    },
    storage: {
      get: async (store, key) => stored.get(`${store}\n${key}`) ?? null,
      entries: async (store) => [...stored].filter(([key]) => key.startsWith(`${store}\n`)).map(([key, value]) => [key.slice(store.length + 1), value]),
      commit: async (writes) => { for (const { store, key, value } of writes) if (value) stored.set(`${store}\n${key}`, value); else stored.delete(`${store}\n${key}`); return true; },
      clear: async () => stored.clear(), tellOthers: () => undefined, onOthers: () => () => undefined,
    },
    cipher: { seal: async (bytes) => bytes, open: async (bytes) => bytes }, now: Date.now,
    after: (ms, run) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); },
  });
  await copy.start();
  await copy.idle();
  const photos = async () => ((await copy.ask({ ask: "conversations" })).value as { groupPhotoUrl?: string }[]).map((line) => line.groupPhotoUrl);
  expect(await photos()).toEqual(["https://old", "https://old"]);
  tell(said(1, [{ table: "comma_conversations", id: "g1", row: group(1, "One again") }], { file: "https://new" }));
  await copy.idle();
  expect(await photos()).toEqual(["https://new", "https://new"]);
  copy.stop();
});
