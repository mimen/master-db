import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import type { ContactCard } from "./ingestContacts";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);

type T = TestConvex<typeof schema>;

/** Posts one address-book export the way the Mini does. */
async function sync(t: T, contacts: ContactCard[], complete = true): Promise<Record<string, unknown>> {
  const response = await t.fetch("/identity/ingest-contacts", {
    method: "POST",
    headers: { Authorization: "Bearer test-secret", "Content-Type": "application/json" },
    body: JSON.stringify({ source: "apple_contact", contacts, ...(complete ? { complete: true } : {}) }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

const people = (t: T) => t.run((ctx) => ctx.db.query("people").collect());
const rows = (t: T) => t.run((ctx) => ctx.db.query("identities").collect());

const messy: ContactCard = { source_contact_id: "messy", display_name: "Alex +1 619-555-0101", phones: ["+1 619-555-0101"], emails: [] };
const clean: ContactCard = { source_contact_id: "clean", display_name: "Alex Rivera", phones: ["(619) 555-0101"], emails: [] };
const other: ContactCard = { source_contact_id: "other", display_name: "Maya Okafor", phones: ["+16195550102"], emails: [] };

// The first request loads every module behind the HTTP router, which alone can outlast a test's 5 seconds.
beforeAll(async () => void (await convexTest(schema, modules).fetch("/identity/ingest-contacts", { method: "POST" })), 60_000);
beforeEach(() => vi.stubEnv("APPLE_CONTACTS_INGEST_SECRET", "test-secret"));
afterEach(() => vi.unstubAllEnvs());

describe("a card that leaves the address book", () => {
  test("stops naming a person who still has a live card, even with the longer name", async () => {
    const t = convexTest(schema, modules);
    await sync(t, [messy, clean, other]);
    expect((await people(t)).map((p) => p.display_name)).toContain("Alex +1 619-555-0101");

    await sync(t, [clean, other]);
    expect((await people(t)).map((p) => p.display_name).sort()).toEqual(["Alex Rivera", "Maya Okafor"]);
  });

  test("keeps the name and handles of a person with no live card, so an old thread is still named", async () => {
    const t = convexTest(schema, modules);
    await sync(t, [clean, other]);
    await sync(t, [clean]);
    const maya = (await people(t)).find((p) => p.display_name === "Maya Okafor");
    expect(maya?.normalized_phones).toEqual(["+16195550102"]);
  });

  test("counts again when it comes back", async () => {
    const t = convexTest(schema, modules);
    await sync(t, [messy, clean, other]);
    await sync(t, [clean, other]);
    await sync(t, [messy, clean, other]);
    expect((await rows(t)).filter((row) => row.withdrawn_at)).toEqual([]);
    expect((await people(t)).map((p) => p.display_name)).toContain("Alex +1 619-555-0101");
  });

  test("a second identical sync writes nothing", async () => {
    const t = convexTest(schema, modules);
    await sync(t, [messy, clean, other]);
    await sync(t, [clean, other]);
    const before = [await people(t), await rows(t)];
    expect(await sync(t, [clean, other])).toMatchObject({ handlesWithdrawn: 0 });
    expect([await people(t), await rows(t)]).toEqual(before);
  });

  test("works through more withdrawn handles than one mutation takes", async () => {
    const t = convexTest(schema, modules);
    const known = Array.from({ length: 220 }, (_, i) => `+1858${String(5550000 + i)}`);
    const card: ContactCard = { source_contact_id: "team", display_name: "Team", phones: known, emails: [] };
    await sync(t, [card]);
    await t.run(async (ctx) => {
      for (let i = 0; i < 210; i++) {
        const value = `+1619${String(5550000 + i)}`;
        await ctx.db.insert("identities", { kind: "phone", value, normalized: value, source: "apple_contact", source_contact_id: value,
          message_count: 0, chat_count: 0, is_self: false, created_at: "x", updated_at: "x" });
      }
    });
    expect(await sync(t, [card])).toMatchObject({ handlesWithdrawn: 210, withdrawalRefused: false });
    expect((await rows(t)).filter((row) => row.withdrawn_at)).toHaveLength(210);
  });
});

describe("an export that may be partial", () => {
  test("without the complete flag, nothing is withdrawn", async () => {
    const t = convexTest(schema, modules);
    await sync(t, [messy, clean, other]);
    expect(await sync(t, [clean, other], false)).not.toHaveProperty("handlesWithdrawn");
    expect((await rows(t)).filter((row) => row.withdrawn_at)).toEqual([]);
  });

  test("one missing more than half the handles is refused, and says so", async () => {
    const t = convexTest(schema, modules);
    await sync(t, [messy, clean, other]);
    expect(await sync(t, [other])).toMatchObject({ handlesWithdrawn: 0, withdrawalRefused: true });
    expect((await rows(t)).filter((row) => row.withdrawn_at)).toEqual([]);
  });

  test("a different account's address book is refused, even though its own handles are added", async () => {
    const t = convexTest(schema, modules);
    await sync(t, [clean, other]);
    const strangers = ["+16195550201", "+16195550202"].map((value) => ({ source_contact_id: value, display_name: value, phones: [value], emails: [] }));
    expect(await sync(t, strangers)).toMatchObject({ handlesWithdrawn: 0, withdrawalRefused: true });
    expect((await rows(t)).filter((row) => row.withdrawn_at)).toEqual([]);
  });

  test("rows from other sources are never withdrawn", async () => {
    const t = convexTest(schema, modules);
    await sync(t, [clean, other]);
    const [alex] = await people(t);
    await t.run((ctx) => ctx.db.insert("identities", { person_id: alex._id, kind: "email", value: "alex@example.test",
      normalized: "alex@example.test", source: "manual", message_count: 0, chat_count: 0, is_self: false, created_at: "x", updated_at: "x" }));
    await sync(t, [clean, other]);
    expect((await rows(t)).find((row) => row.source === "manual")?.withdrawn_at).toBeUndefined();
  });
});

describe("two cards merged into one", () => {
  test("the merged card names the person, and both old spellings of the number still resolve to them", async () => {
    const t = convexTest(schema, modules);
    await sync(t, [messy, clean, other]);
    await sync(t, [{ ...clean, source_contact_id: "merged" }, other]);
    const alex = (await people(t)).filter((p) => p.normalized_phones.includes("+16195550101"));
    expect(alex).toMatchObject([{ display_name: "Alex Rivera" }]);
    expect((await rows(t)).filter((row) => row.person_id === alex[0]._id).map((row) => row.value).sort())
      .toEqual(["(619) 555-0101", "+1 619-555-0101"]);
  });

  test("an address added to one person's card never joins two people", async () => {
    const t = convexTest(schema, modules);
    const bob: ContactCard = { source_contact_id: "bob", display_name: "Bob", phones: [], emails: ["office@example.test"] };
    await sync(t, [other, bob]);
    await sync(t, [{ ...other, emails: ["office@example.test"] }, bob]);
    expect((await people(t)).filter((p) => p.merged_into)).toEqual([]);
  });

  test("malformed JSON shapes return HTTP 400 instead of crashing with 500", async () => {
    const t = convexTest(schema, modules);
    const post = (body: unknown) =>
      t.fetch("/identity/ingest-contacts", {
        method: "POST",
        headers: { Authorization: "Bearer test-secret", "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post(null)).status).toBe(400);
    expect((await post({ source: 123, contacts: [] })).status).toBe(400);
    expect((await post({ source: "apple_contact", complete: true, contacts: [{ display_name: "Bad" }] })).status).toBe(400);
    expect((await post({ source: "apple_contact", contacts: [{ phones: [], emails: [], img_url: "data:image/png;base64,abc" }] })).status).toBe(400);
  });
});
