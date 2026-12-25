import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import schema from "../schema";
import { normalizeModules } from "../test-utils.vitest";

import type { ContactCard } from "./ingestContacts";

const modules = normalizeModules(import.meta.glob("../**/*.*s"), import.meta.url);

type T = TestConvex<typeof schema>;

/** Posts one address-book export the way the Mini does. */
async function sync(t: T, ...contacts: ContactCard[]): Promise<void> {
  const response = await t.fetch("/identity/ingest-contacts", {
    method: "POST",
    headers: { Authorization: "Bearer test-secret", "Content-Type": "application/json" },
    body: JSON.stringify({ source: "apple_contact", contacts, complete: true }),
  });
  expect(response.status).toBe(200);
}

const rows = (t: T) => t.run((ctx) => ctx.db.query("identities").collect());
/** Every person with a name, and the numbers and emails their live rows give them. */
async function people(t: T): Promise<Record<string, string[]>> {
  const all = await t.run((ctx) => ctx.db.query("people").collect());
  return Object.fromEntries(all.filter((p) => !p.merged_into && p.display_name)
    .map((p) => [p.display_name!, [...p.normalized_phones, ...p.normalized_emails].sort()]));
}

const HOME = "+16195550100";
const card = (id: string, display_name: string, ...phones: string[]): ContactCard => ({ source_contact_id: id, display_name, phones, emails: [] });
const mom = card("mom", "Maya Okafor", HOME, "+16195550101");
const dad = card("dad", "Theo Okafor", HOME, "+16195550102");

beforeAll(async () => void (await convexTest(schema, modules).fetch("/identity/ingest-contacts", { method: "POST" })), 60_000);
beforeEach(() => vi.stubEnv("APPLE_CONTACTS_INGEST_SECRET", "test-secret"));
afterEach(() => vi.unstubAllEnvs());

const separate = { "Maya Okafor": [HOME, "+16195550101"], "Theo Okafor": [HOME, "+16195550102"] };

describe("two address-book cards that share a number", () => {
  test("stay two people, each with the shared number", async () => {
    const t = convexTest(schema, modules);
    await sync(t, mom, dad);
    expect(await people(t)).toEqual(separate);
  });

  test("whichever card comes first, or later on its own", async () => {
    const together = convexTest(schema, modules);
    await sync(together, dad, mom);
    expect(await people(together)).toEqual(separate);

    const later = convexTest(schema, modules);
    await sync(later, mom);
    await sync(later, mom, dad);
    expect(await people(later)).toEqual(separate);
  });

  test("and the same address book again writes nothing", async () => {
    const t = convexTest(schema, modules);
    await sync(t, mom, dad);
    const before = await rows(t);
    await sync(t, mom, dad);
    await sync(t, dad, mom);
    expect(await rows(t)).toEqual(before);
  });

  test("with the shared number as a card's only one", async () => {
    const t = convexTest(schema, modules);
    await sync(t, mom, card("dad", "Theo Okafor", HOME));
    // The number written another way is still Theo's own card, not a third person.
    await sync(t, mom, card("dad", "Theo Okafor", "(619) 555-0100"));
    expect(await people(t)).toEqual({ "Maya Okafor": [HOME, "+16195550101"], "Theo Okafor": [HOME] });
  });

  test("a shared email does the same", async () => {
    const t = convexTest(schema, modules);
    const at = (id: string, name: string): ContactCard => ({ source_contact_id: id, display_name: name, phones: [], emails: ["Family@example.test"] });
    await sync(t, at("a", "Maya Okafor"), at("b", "Theo Okafor"));
    expect(Object.keys(await people(t)).sort()).toEqual(["Maya Okafor", "Theo Okafor"]);
  });
});

describe("what still makes one person", () => {
  test("two cards with the same name and a shared number", async () => {
    const t = convexTest(schema, modules);
    await sync(t, mom, card("copy", " maya  okafor ", HOME, "+16195550109"));
    expect(Object.values(await people(t))).toEqual([[HOME, "+16195550101", "+16195550109"]]);
  });

  test("two cards with one first name, or of which one has only part of the other's name", async () => {
    for (const short of ["Maya", "maya +1 619-555-0100", "Okafor", "Maya Venue"]) {
      const t = convexTest(schema, modules);
      await sync(t, mom, card("copy", short, HOME, "+16195550109"));
      expect(Object.values(await people(t))).toEqual([[HOME, "+16195550101", "+16195550109"]]);
    }
  });

  test("a card without a name", async () => {
    const t = convexTest(schema, modules);
    await sync(t, mom, { source_contact_id: "blank", phones: [HOME], emails: [] });
    expect(await people(t)).toEqual({ "Maya Okafor": [HOME, "+16195550101"] });
  });

  test("an address book whose cards all got new ids", async () => {
    const t = convexTest(schema, modules);
    await sync(t, mom, dad);
    const ids = async () => Object.fromEntries((await t.run((ctx) => ctx.db.query("people").collect())).map((p) => [p.display_name, p._id]));
    const before = await ids();
    await sync(t, { ...dad, source_contact_id: "dad-2" }, { ...mom, source_contact_id: "mom-2" });
    expect(await ids()).toEqual(before);
    expect(await people(t)).toEqual(separate);
  });

  test("the thread's person, known before either card, is the first card's", async () => {
    const t = convexTest(schema, modules);
    const now = new Date().toISOString();
    const thread = await t.run(async (ctx) => {
      const id = await ctx.db.insert("people", { normalized_phones: [HOME], normalized_emails: [], identity_count: 1, message_count: 0, is_self: false, auto_clustered: true, created_at: now, updated_at: now });
      await ctx.db.insert("identities", { person_id: id, kind: "phone", value: HOME, normalized: HOME, message_count: 0, chat_count: 0, is_self: false, source: "participant", created_at: now, updated_at: now });
      return id;
    });
    await sync(t, mom, dad);
    expect((await t.run((ctx) => ctx.db.get(thread)))?.display_name).toBe("Maya Okafor");
    expect(await people(t)).toEqual(separate);
  });

  test("people joined before this rule stay joined until somebody separates them", async () => {
    const t = convexTest(schema, modules);
    await sync(t, mom, card("dad", "Theo Okafor", "+16195550102"));
    const everyone = await t.run((ctx) => ctx.db.query("people").collect());
    await t.run(async (ctx) => {
      const [first] = everyone;
      for (const row of await ctx.db.query("identities").collect()) await ctx.db.patch(row._id, { person_id: first!._id });
    });
    await sync(t, mom, dad);
    const owners = new Set((await rows(t)).map((row) => row.person_id));
    expect(owners.size).toBe(1);
  });
});

describe("a shared number", () => {
  const photo = async (t: T, address: string, bytes: string) => {
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([bytes])));
    return await t.mutation(internal.comma.photos.setContactPhoto, { address, storageId, hash: bytes.repeat(64) });
  };
  const withPhotos = async (t: T) => (await t.run((ctx) => ctx.db.query("people").collect())).filter((p) => p.photoHash).map((p) => p.display_name);

  test("gives its photo to neither person, and their own numbers still do", async () => {
    const t = convexTest(schema, modules);
    await sync(t, mom, dad);
    expect(await photo(t, HOME, "a")).toBe(false);
    expect(await withPhotos(t)).toEqual([]);
    expect(await photo(t, "+16195550102", "b")).toBe(true);
    expect(await withPhotos(t)).toEqual(["Theo Okafor"]);
  });

  test("still gives its photo when both cards are one person's", async () => {
    const t = convexTest(schema, modules);
    await sync(t, mom, card("copy", "Maya", HOME));
    expect(await photo(t, HOME, "a")).toBe(true);
  });
});

test("a card that drops the shared number loses it, while the other card keeps it", async () => {
  const t = convexTest(schema, modules);
  await sync(t, mom, dad);
  await sync(t, { ...mom, phones: ["+16195550101"] }, dad);
  const live = (await rows(t)).filter((row) => !row.withdrawn_at && row.normalized === HOME);
  expect(live.map((row) => row.source_contact_id)).toEqual(["dad"]);
});
