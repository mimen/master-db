import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { BBContact } from "./bb-types";
import type { BlueBubbles } from "./bluebubbles";
import { IdentitySync, toContactCard } from "./identity-sync";

describe("toContactCard", () => {
  test("prefers displayName, then nickname, then assembled first+last", () => {
    const c: BBContact = { displayName: "Chase P.", firstName: "Chase", lastName: "Petersen" };
    expect(toContactCard(c).display_name).toBe("Chase P.");
  });

  test("falls back to nickname when displayName is missing", () => {
    const c: BBContact = { nickname: "Chasey", firstName: "Chase" };
    expect(toContactCard(c).display_name).toBe("Chasey");
  });

  test("falls back to assembled first+last when neither displayName nor nickname is set", () => {
    const c: BBContact = { firstName: "Chase", lastName: "Petersen" };
    expect(toContactCard(c).display_name).toBe("Chase Petersen");
  });

  test("display_name is undefined when the card has no name fields at all", () => {
    const c: BBContact = {};
    expect(toContactCard(c).display_name).toBeUndefined();
  });

  test("collects all phone and email addresses, dropping empty ones", () => {
    const c: BBContact = {
      phoneNumbers: [{ address: "6195551234" }, { address: "" }, { address: "8585559876" }],
      emails: [{ address: "chase@example.com" }],
    };
    const card = toContactCard(c);
    expect(card.phones).toEqual(["6195551234", "8585559876"]);
    expect(card.emails).toEqual(["chase@example.com"]);
  });

  test("a card with no phones or emails produces empty arrays, not undefined", () => {
    const c: BBContact = { displayName: "No Handles" };
    const card = toContactCard(c);
    expect(card.phones).toEqual([]);
    expect(card.emails).toEqual([]);
  });

  test("never includes avatar bytes — a photo alone can exceed Convex's 1MiB doc cap", () => {
    const c: BBContact = { displayName: "Has Photo", avatar: "  base64data  " };
    expect(toContactCard(c)).not.toHaveProperty("img_url");
  });

  test("passes through first_name/last_name/nickname/source_contact_id alongside the assembled display_name", () => {
    const c: BBContact = {
      id: "UUID-ABC:ABPerson",
      displayName: "Chase P.",
      firstName: "Chase",
      lastName: "Petersen",
      nickname: "Chasey",
    };
    const card = toContactCard(c);
    expect(card.display_name).toBe("Chase P.");
    expect(card.first_name).toBe("Chase");
    expect(card.last_name).toBe("Petersen");
    expect(card.nickname).toBe("Chasey");
    expect(card.source_contact_id).toBe("UUID-ABC:ABPerson");
  });

  test("first_name/last_name/nickname/source_contact_id are undefined, not empty strings, when absent", () => {
    const c: BBContact = { displayName: "No Structure" };
    const card = toContactCard(c);
    expect(card.first_name).toBeUndefined();
    expect(card.last_name).toBeUndefined();
    expect(card.nickname).toBeUndefined();
    expect(card.source_contact_id).toBeUndefined();
  });
});

describe("IdentitySync.syncOnce", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function setup(cards: BBContact[][]) {
    let posts = 0;
    let clock = 0;
    let call = 0;
    globalThis.fetch = (async () => {
      posts++;
      return Response.json({ peopleCreated: 0, peopleReused: 1 });
    }) as unknown as typeof fetch;
    const client = { contacts: async () => ({ ok: true as const, value: cards[Math.min(call++, cards.length - 1)] }) } as unknown as BlueBubbles;
    const sync = new IdentitySync(client, { convexSiteUrl: "https://x.convex.site", appleContactsIngestSecret: "s" }, undefined, () => clock);
    return { sync, posts: () => posts, advance: (ms: number) => (clock += ms) };
  }

  const ana: BBContact = { id: "a", displayName: "Ana", phoneNumbers: [{ address: "6195551234" }] };
  const bo: BBContact = { id: "b", displayName: "Bo", emails: [{ address: "bo@example.com" }] };

  test("an unchanged address book is not re-pushed within a day, even reordered", async () => {
    const { sync, posts, advance } = setup([[ana, bo], [bo, ana]]);
    await sync.syncOnce();
    advance(10 * 60 * 1000);
    await sync.syncOnce();
    expect(posts()).toBe(1);
  });

  test("says the export is complete, so handles that left the address book can be withdrawn", async () => {
    const { sync } = setup([[ana, bo]]);
    let sent: unknown;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return Response.json({ peopleCreated: 0, peopleReused: 2 });
    }) as unknown as typeof fetch;
    await sync.syncOnce();
    expect(sent).toMatchObject({ source: "apple_contact", complete: true });
  });

  test("a tick during a push joins it instead of starting another", async () => {
    const { sync, posts } = setup([[ana], [ana, bo]]);
    await Promise.all([sync.syncOnce(), sync.syncOnce()]);
    expect(posts()).toBe(1);
    await sync.syncOnce();
    expect(posts()).toBe(2);
  });

  test("an edited card is pushed on the next tick", async () => {
    const { sync, posts } = setup([[ana, bo], [ana, { ...bo, displayName: "Bo Renamed" }]]);
    await sync.syncOnce();
    await sync.syncOnce();
    expect(posts()).toBe(2);
  });

  test("an unchanged address book is re-pushed once a day", async () => {
    const { sync, posts, advance } = setup([[ana]]);
    await sync.syncOnce();
    advance(24 * 60 * 60 * 1000);
    await sync.syncOnce();
    expect(posts()).toBe(2);
  });

  test("BlueBubbles being down is a missed sync, not an unhandled rejection, and the next tick syncs", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { posts } = setup([[ana]]);
      let down = true;
      const client = {
        contacts: async () => {
          if (down) throw new Error("Unable to connect");
          return { ok: true as const, value: [ana] };
        },
      } as unknown as BlueBubbles;
      const sync = new IdentitySync(client, { convexSiteUrl: "https://x.convex.site", appleContactsIngestSecret: "s" });
      expect(await sync.syncOnce()).toBeNull();
      expect(posts()).toBe(0);
      down = false;
      expect(await sync.syncOnce()).toMatchObject({ ok: true });
      expect(posts()).toBe(1);
    } finally { log.mockRestore(); }
  });

  test("a failed push is retried on the next tick", async () => {
    const { sync } = setup([[ana]]);
    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await sync.syncOnce();
    let retried = 0;
    globalThis.fetch = (async () => {
      retried++;
      return Response.json({ peopleCreated: 0, peopleReused: 1 });
    }) as unknown as typeof fetch;
    await sync.syncOnce();
    expect(retried).toBe(1);
  });
});
