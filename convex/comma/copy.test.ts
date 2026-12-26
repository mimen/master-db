import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { VIEWS_VERSION } from "../../apps/imsg/shared/views-version";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { ALLOWED_EMAIL } from "../_lib/authed";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import { loggedDb } from "./changeLog";
import { FOLLOWED, SHARDS } from "./followed";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);

const NOW = Date.UTC(2026, 11, 23, 12);

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW }));
afterEach(() => vi.useRealTimers());

const setup = () => {
  const t = convexTest(schema, modules);
  const me = t.withIdentity({ subject: "me", email: ALLOWED_EMAIL });
  /** A mutation as the logged builders run it. */
  const write = <T>(run: (ctx: MutationCtx) => Promise<T>) => t.run(async (ctx) => {
    const { db, flush } = loggedDb(ctx.db);
    const result = await run({ ...ctx, db } as MutationCtx);
    await flush();
    return result;
  });
  return { t, me, write };
};

const person = (name: string) => ({
  display_name: name, normalized_phones: [], normalized_emails: [], identity_count: 0, message_count: 0, is_self: false, auto_clustered: false,
  created_at: "2026-01-01", updated_at: "2026-01-01",
});
const conversation = (key: string) => ({
  platform: "imessage" as const, conversationKey: key, displayName: key, isGroup: false, participants: [], lastMessageAt: 0, isSpam: false, updatedAt: 0,
});

const zero = () => Array.from({ length: SHARDS }, () => 0);

const LIMIT = 5 * 1024 * 1024;

/** What a device does with `follow`: gather every part, apply all of it, then ask again from the new place. */
async function catchUp(me: ReturnType<typeof setup>["me"], copy: Map<string, unknown>, place: number[], between = async () => {}): Promise<number[]> {
  let within: { shard: number; rows: number } | undefined;
  for (;;) {
    const answer = await me.query(api.comma.copy.follow, { after: place, ...(within ? { within } : {}) });
    expect(answer.refill).toBe(false);
    expect(JSON.stringify(answer).length).toBeLessThan(LIMIT);
    for (const { id, row } of answer.rows) {
      if (row === null) copy.delete(id);
      else copy.set(id, row);
    }
    ({ place, within } = answer);
    if (!answer.more) return place;
    await between();
  }
}

async function everything(t: ReturnType<typeof setup>["t"]): Promise<Map<string, unknown>> {
  const rows = await t.run(async (ctx) => (await Promise.all(FOLLOWED.map((table) => ctx.db.query(table).collect()))).flat());
  return new Map(rows.map((row) => [row._id, row]));
}

describe("the change log", () => {
  test("notes every kind of write once, in the mutation that made it", async () => {
    const { t, me, write } = setup();
    const id = await write((ctx) => ctx.db.insert("people", person("Ann")));
    await write((ctx) => ctx.db.patch(id, { nickname: "A" }));
    await write((ctx) => ctx.db.patch("people", id, { nickname: "B" }));
    await write((ctx) => ctx.db.replace(id, person("Anne")));
    await write(async (ctx) => {
      await ctx.db.patch(id, { nickname: "C" });
      await ctx.db.patch(id, { nickname: "D" });
    });
    await write((ctx) => ctx.db.delete(id));
    const lines = await t.run((ctx) => ctx.db.query("comma_copy_log").collect());
    expect(lines.map((line) => line.changes)).toEqual([
      ...Array.from({ length: 5 }, () => [{ table: "people", id }]),
      [{ table: "people", id, deleted: true }],
    ]);
    const { place } = await me.query(api.comma.copy.follow, {});
    expect(place.reduce((a, b) => a + b, 0)).toBe(6);
  });

  test("costs nothing when a mutation changes nothing a device keeps", async () => {
    const { t, write } = setup();
    await write((ctx) => ctx.db.insert("comma_slack_events", { eventId: "e", receivedAt: 1 }));
    await write(async (ctx) => { await ctx.db.query("people").first(); });
    expect(await t.run((ctx) => ctx.db.query("comma_copy_heads").collect())).toEqual([]);
  });

  test("a mutation that fails leaves no line", async () => {
    const { t, write } = setup();
    await expect(write(async (ctx) => {
      await ctx.db.insert("people", person("Ann"));
      throw new Error("refused");
    })).rejects.toThrow("refused");
    expect(await t.run((ctx) => ctx.db.query("comma_copy_log").collect())).toEqual([]);
    expect(await everything(t)).toEqual(new Map());
  });

  test("one mutation that changes thousands of rows writes a few lines, and all of it arrives", async () => {
    const { t, me, write } = setup();
    await write(async (ctx) => { for (let i = 0; i < 2_300; i++) await ctx.db.insert("people", person(`P${i}`)); });
    expect((await t.run((ctx) => ctx.db.query("comma_copy_log").collect())).map((line) => line.changes.length)).toEqual([1_000, 1_000, 300]);
    const copy = new Map<string, unknown>();
    await catchUp(me, copy, zero());
    expect(copy.size).toBe(2_300);
  });

  test("real mutations reach it: a settle changes the conversation's state, and the device hears", async () => {
    const { t, me } = setup();
    const conversationId = await t.run((ctx) => ctx.db.insert("comma_conversations", {
      ...conversation("dm:+15550000001"), lastMessageAt: 5,
      lastMessage: { guid: "m", text: "hi", dateCreated: 5, isFromMe: false, senderName: null, hasAttachments: false },
    }));
    const { place } = await me.query(api.comma.copy.follow, {});
    await me.mutation(api.comma.triage.settle, { conversationId });
    const { rows } = await me.query(api.comma.copy.follow, { after: place });
    expect(rows.map((row) => row.table)).toContain("comma_conversation_state");
  }, 30_000);

  test("no file outside convex/comma and convex/identity writes a table a device keeps", () => {
    const root = join(import.meta.dirname, "..");
    const outside = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !/^(comma|identity|_generated|schema|node_modules)\//.test(file) && !/\.(test|vitest)\.ts$/.test(file));
    expect(outside.length).toBeGreaterThan(40);
    const names = new RegExp(`["'](${FOLLOWED.join("|")})["']`);
    const writers = outside.filter((file) => {
      const source = readFileSync(join(root, file), "utf8");
      return names.test(source) && /\.db\s*\.(insert|patch|replace|delete)\(/.test(source);
    });
    expect(writers.map((file) => relative(".", file))).toEqual([]);
  });
});

describe("following", () => {
  test("a device that fills while writes land ends with exactly the server's rows", async () => {
    const { t, me, write } = setup();
    let seed = 11;
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const ids: Id<"people">[] = [];
    const change = () => write(async (ctx) => {
      for (let i = random(3); i >= 0; i--) {
        const id = ids[random(Math.max(1, ids.length))];
        const kind = random(10);
        if (!id || kind < 5) ids.push(await ctx.db.insert("people", person(`P${random(1_000)}`)));
        else if (kind < 9) await ctx.db.patch(id, { nickname: `N${random(1_000)}` });
        else { await ctx.db.delete(id); ids.splice(ids.indexOf(id), 1); }
      }
    });
    for (let i = 0; i < 260; i++) await change();
    const copy = new Map<string, unknown>();
    let { place } = await me.query(api.comma.copy.follow, {});
    for (const table of FOLLOWED) {
      for (let cursor: string | null = null, done = false; !done;) {
        const page: { rows: { _id: string }[]; cursor: string; done: boolean } = await me.query(api.comma.copy.fill, { table, cursor });
        for (const row of page.rows) copy.set(row._id, row);
        ({ cursor, done } = page);
        await change();
      }
    }
    place = await catchUp(me, copy, place);
    expect(copy).toEqual(await everything(t));
    for (let round = 0; round < 40; round++) {
      for (let i = random(5); i >= 0; i--) await change();
      place = await catchUp(me, copy, place);
      expect(copy).toEqual(await everything(t));
    }
  });

  test("large emails come in parts below Convex's limit, and a write landing between two parts loses nothing", async () => {
    const { t, me, write } = setup();
    const conversationId = await t.run((ctx) => ctx.db.insert("comma_conversations", conversation("gmail:1")));
    const email = (i: number) => ({
      platform: "gmail" as const, guid: `e${i}`, conversationId, dateCreated: i, isFromMe: false, text: `mail ${i}`, edited: false, retracted: false,
      isGroupEvent: false, mentions: [], attachmentGuids: [], sourceVersion: 1,
      gmail: { from: { address: "a@example.test", name: null }, to: [], cc: [], bulk: false, html: `<p>${"x".repeat(300_000)}</p>` },
    });
    const ids: Id<"comma_messages">[] = [];
    // One mutation, so all 40 are on one line of the log, and one line alone is over the limit.
    await write(async (ctx) => { for (let i = 0; i < 40; i++) ids.push(await ctx.db.insert("comma_messages", email(i))); });
    for (let i = 40; i < 60; i++) await write(async (ctx) => { ids.push(await ctx.db.insert("comma_messages", email(i))); });
    const copy = new Map<string, unknown>();
    let parts = 0;
    await catchUp(me, copy, zero(), async () => {
      parts++;
      await write(async (ctx) => {
        await ctx.db.insert("people", person(`between ${parts}`));
        await ctx.db.patch(ids[parts]!, { text: `edited ${parts}` });
        await ctx.db.delete(ids[59 - parts]!);
      });
    });
    expect(parts).toBeGreaterThan(3);
    const server = await everything(t);
    server.delete(conversationId);
    expect(copy).toEqual(server);
  }, 30_000);

  test("a device too far behind, ahead of the log, or with a foreign place is told to fill again", async () => {
    const { t, me, write } = setup();
    for (let i = 0; i < 80; i++) await write((ctx) => ctx.db.insert("people", person(`P${i}`)));
    const { place } = await me.query(api.comma.copy.follow, {});
    vi.setSystemTime(NOW + 31 * 24 * 3_600_000);
    await write((ctx) => ctx.db.insert("people", person("new")));
    await t.mutation(internal.comma.copy.trim, { shard: 0 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const kept = await t.run((ctx) => ctx.db.query("comma_copy_log").collect());
    expect(kept.length).toBe(1);
    const refill = async (after: number[]) => (await me.query(api.comma.copy.follow, { after })).refill;
    expect(await refill(zero())).toBe(true);
    expect(await refill(place)).toBe(false);
    expect(await refill(place.map((seq) => seq + 5))).toBe(true);
    expect(await refill([1, 2, 3])).toBe(true);
  });

  test("weeks of changes to the same few rows come in parts, so no read goes on too long", async () => {
    const { t, me, write } = setup();
    const id = await write((ctx) => ctx.db.insert("people", person("Alex")));
    const line = { changes: Array.from({ length: 1_000 }, () => ({ table: "people" as const, id })) };
    await t.run(async (ctx) => {
      const head = (await ctx.db.query("comma_copy_heads").first())!;
      for (let i = 1; i <= 9; i++) await ctx.db.insert("comma_copy_log", { shard: head.shard, seq: head.seq + i, ...line });
      await ctx.db.patch(head._id, { seq: head.seq + 9 });
    });
    let place = zero();
    let parts = 0;
    for (let more = true; more; parts++) {
      const answer = await me.query(api.comma.copy.follow, { after: place });
      expect(answer.place).not.toEqual(place);
      ({ place, more } = answer);
    }
    expect(parts).toBeGreaterThan(2);
    expect(place).toEqual((await me.query(api.comma.copy.follow, {})).place);
  });

  test("raising the version shows in every answer", async () => {
    const { t, me } = setup();
    expect((await me.query(api.comma.copy.follow, {})).version).toBe(0);
    await t.mutation(internal.comma.copy.raiseVersion, {});
    expect((await me.query(api.comma.copy.follow, { after: zero() })).version).toBe(1);
  });

  test("the terms name the view code here and the copy version, and only for the owner", async () => {
    const { t, me } = setup();
    expect(await me.query(api.comma.copy.terms, {})).toEqual({ views: VIEWS_VERSION, version: 0 });
    await t.mutation(internal.comma.copy.raiseVersion, {});
    expect((await me.query(api.comma.copy.terms, {})).version).toBe(1);
    await expect(t.query(api.comma.copy.terms, {})).rejects.toThrow();
  });

  test("an account's credentials never leave the server", async () => {
    const { me, write } = setup();
    await write((ctx) => ctx.db.insert("comma_accounts", {
      platform: "slack", externalId: "T1", label: "Work", selfHandles: [], health: "ok", createdAt: 1,
      credentials: { keyVersion: 1, iv: "iv", ciphertext: "secret" },
    }));
    const filled = await me.query(api.comma.copy.fill, { table: "comma_accounts", cursor: null });
    const followed = await me.query(api.comma.copy.follow, { after: zero() });
    expect(filled.rows).toHaveLength(1);
    expect(followed.rows).toHaveLength(1);
    expect(JSON.stringify([filled, followed])).not.toMatch(/secret|credentials/);
  });

  test("only Milad can read it", async () => {
    const { t } = setup();
    await expect(t.query(api.comma.copy.follow, {})).rejects.toThrow("Unauthorized");
    await expect(t.query(api.comma.copy.fill, { table: "people", cursor: null })).rejects.toThrow("Unauthorized");
  });
});
