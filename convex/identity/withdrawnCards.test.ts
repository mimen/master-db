import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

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
    const phones = Array.from({ length: 450 }, (_, i) => `+1619${String(5550000 + i)}`);
    const card = (value: string): ContactCard => ({ source_contact_id: value, display_name: value, phones: [value], emails: [] });
    const keep = Array.from({ length: 500 }, (_, i) => card(`+1858${String(5550000 + i)}`));
    await sync(t, [...keep, ...phones.map(card)]);
    expect(await sync(t, keep)).toMatchObject({ handlesWithdrawn: 450 });
    expect((await rows(t)).filter((row) => row.withdrawn_at)).toHaveLength(450);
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
  test("a person left with no handles is folded into the merged card's person, notes and tags included", async () => {
    const t = convexTest(schema, modules);
    const phone: ContactCard = { source_contact_id: "a", display_name: "Sam Lee", phones: ["+16195550103"], emails: [] };
    const email: ContactCard = { source_contact_id: "b", display_name: "Sam", phones: [], emails: ["sam@example.test"] };
    await sync(t, [phone, email, other]);
    const gone = (await people(t)).find((p) => p.display_name === "Sam")!;
    await t.run(async (ctx) => {
      await ctx.db.patch(gone._id, { notes: "met at the ranch", is_favorite: true });
      await ctx.db.insert("tags", { person_id: gone._id, tag: "crew", created_at: "x" });
    });

    await sync(t, [{ ...phone, emails: ["sam@example.test"] }, other]);
    const after = await people(t);
    const kept = after.find((p) => p.display_name === "Sam Lee")!;
    expect(after.find((p) => p._id === gone._id)?.merged_into).toBe(kept._id);
    expect(kept).toMatchObject({ notes: "met at the ranch", is_favorite: true, normalized_emails: ["sam@example.test"] });
    expect(kept.display_name_locked).toBeUndefined();
    expect((await t.run((ctx) => ctx.db.query("tags").collect())).map((tag) => tag.person_id)).toEqual([kept._id]);
  });

  test("a person who still has another handle is left alone", async () => {
    const t = convexTest(schema, modules);
    const a: ContactCard = { source_contact_id: "a", display_name: "Ana", phones: ["+16195550104"], emails: [] };
    const b: ContactCard = { source_contact_id: "b", display_name: "Bo", phones: ["+16195550105", "+16195550106"], emails: [] };
    await sync(t, [a, b]);
    await sync(t, [{ ...a, phones: ["+16195550104", "+16195550105"] }, { ...b, phones: ["+16195550106"] }]);
    expect((await people(t)).filter((p) => p.merged_into)).toEqual([]);
  });
});
