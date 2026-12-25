import { describe, expect, test } from "bun:test";
import {
  canonicalCompareJson,
  compareKeys,
  createSideBySide,
  hashConversationId,
  LONG_DIFF_MS,
  normalizeForCompare,
  SIDE_BY_SIDE_KEY,
  type SideBySideRecord,
  type SideBySideStore,
} from "./side-by-side";

function memoryStore(): SideBySideStore & { raw(): string | null } {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    raw: () => data.get(SIDE_BY_SIDE_KEY) ?? null,
  };
}

function fakeClock(start = Date.UTC(2026, 11, 23, 18, 0, 0)) {
  let time = start;
  const timers = new Map<number, { at: number; run: () => void }>();
  let nextId = 1;
  return {
    now: () => time,
    after: (ms: number, run: () => void) => {
      const id = nextId++;
      timers.set(id, { at: time + ms, run });
      return () => { timers.delete(id); };
    },
    advance(ms: number) {
      time += ms;
      for (const [id, entry] of [...timers]) {
        if (entry.at <= time) {
          timers.delete(id);
          entry.run();
        }
      }
    },
  };
}

describe("side-by-side comparator", () => {
  test("clean matches record counts, platforms, and hashed IDs without leaking raw text, names, or IDs, and ignore gmail.historyId", () => {
    const store = memoryStore();
    const clock = fakeClock();
    const sbs = createSideBySide({ store, now: clock.now, after: clock.after, flushAfterMs: 0 });

    const secretText = "SUPER_SECRET_MESSAGE_TEXT_42";
    const secretName = "Secret Person Name";
    const rawConvId = "conv-raw-secret-id-99";

    const copyRow = {
      _id: rawConvId,
      platform: "gmail",
      displayName: secretName,
      lastMessage: { text: secretText, dateCreated: 1000 },
      gmail: { subject: "Confidential", historyId: "11111" },
    };
    const liveRow = {
      gmail: { historyId: "99999", subject: "Confidential" },
      lastMessage: { dateCreated: 1000, text: secretText },
      displayName: secretName,
      platform: "gmail",
      _id: rawConvId,
    };

    expect(normalizeForCompare(copyRow)).toEqual(normalizeForCompare(liveRow));

    const first = sbs.compare({
      key: `messages:${rawConvId}:50`,
      conversationIds: [rawConvId],
      platforms: ["gmail"],
      copyValue: [copyRow],
      liveValue: [liveRow],
      ready: true,
    });
    expect(first).toEqual({ useCopy: true, differed: false, fallenBack: false });

    // Re-comparing the identical pair on an unrelated render does not inflate comparison counts.
    sbs.compare({
      key: `messages:${rawConvId}:50`,
      conversationIds: [rawConvId],
      platforms: ["gmail"],
      copyValue: [copyRow],
      liveValue: [liveRow],
      ready: true,
    });

    // A second platform conversation increments totals cleanly.
    const second = sbs.compare({
      key: "messages:conv-imsg-1:50",
      conversationIds: ["conv-imsg-1", "conv-slack-1"],
      platforms: ["imessage", "slack"],
      copyValue: [{ _id: "m1", text: "hi" }],
      liveValue: [{ _id: "m1", text: "hi" }],
      ready: true,
    });
    expect(second.useCopy).toBe(true);

    const serialized = store.raw()!;
    expect(serialized).not.toContain(secretText);
    expect(serialized).not.toContain(secretName);
    expect(serialized).not.toContain(rawConvId);
    expect(serialized).not.toContain("conv-imsg-1");

    const parsed = JSON.parse(serialized) as SideBySideRecord;
    const day = Object.values(parsed.days)[0]!;
    expect(day.comparisons).toBe(2);
    expect(day.conversations).toContain(hashConversationId(rawConvId));
    expect(day.conversations).toHaveLength(3);
    expect(day.platforms).toEqual({ imessage: 1, slack: 1, gmail: 1 });
    expect(day.shortDiffs).toBe(0);
    expect(day.longDiffs).toBe(0);
    expect(parsed.fallenBackAt).toBeUndefined();
  });

  test("transient difference under 10 s corrects screen to live value and counts shortDiffs without tripping fallback", () => {
    const store = memoryStore();
    const clock = fakeClock();
    const sbs = createSideBySide({ store, now: clock.now, after: clock.after, flushAfterMs: 0 });
    let notified = 0;
    sbs.subscribe(() => { notified++; });

    const diff = sbs.compare({
      key: "conversations",
      conversationIds: ["c1"],
      platforms: ["imessage"],
      copyValue: [{ _id: "c1", unreadCount: 1 }],
      liveValue: [{ _id: "c1", unreadCount: 0 }],
      ready: true,
    });
    expect(diff).toEqual({ useCopy: false, differed: true, fallenBack: false });
    expect(sbs.isFallenBack()).toBe(false);

    // 4 seconds later, copy catches up — resolves as a shortDiff, no fallback.
    clock.advance(4_000);
    const healed = sbs.compare({
      key: "conversations",
      conversationIds: ["c1"],
      platforms: ["imessage"],
      copyValue: [{ _id: "c1", unreadCount: 0 }],
      liveValue: [{ _id: "c1", unreadCount: 0 }],
      ready: true,
    });
    expect(healed).toEqual({ useCopy: true, differed: false, fallenBack: false });
    expect(sbs.isFallenBack()).toBe(false);
    expect(notified).toBe(0);

    // Advancing past 10 s after healing must NOT fire a stale timer.
    clock.advance(LONG_DIFF_MS + 5_000);
    expect(sbs.isFallenBack()).toBe(false);

    const day = Object.values(sbs.readRecord().days)[0]!;
    expect(day.shortDiffs).toBe(1);
    expect(day.longDiffs).toBe(0);
  });

  test("planted difference lasting over 10 s while connected automatically trips fallback and persists fallenBackAt", () => {
    const store = memoryStore();
    const clock = fakeClock();
    const sbs = createSideBySide({ store, now: clock.now, after: clock.after, flushAfterMs: 0 });
    let fallbackEvents = 0;
    sbs.subscribe(() => {
      if (sbs.isFallenBack()) fallbackEvents++;
    });

    // Plant a mismatch on "conversations" even though copy and live payloads are identical.
    sbs.plantDifference("conversations");
    const duringDiff = sbs.compare({
      key: "conversations",
      conversationIds: ["c1"],
      platforms: ["imessage"],
      copyValue: [{ _id: "c1", text: "same" }],
      liveValue: [{ _id: "c1", text: "same" }],
      ready: true,
    });
    expect(duringDiff).toEqual({ useCopy: false, differed: true, fallenBack: false });

    // At 9.9 s, still not fallen back.
    clock.advance(LONG_DIFF_MS - 100);
    expect(sbs.isFallenBack()).toBe(false);

    // Crossing 10 s trips automatic fallback even with no further compare() calls.
    clock.advance(200);
    expect(sbs.isFallenBack()).toBe(true);
    expect(fallbackEvents).toBe(1);

    const persisted = JSON.parse(store.raw()!) as SideBySideRecord;
    expect(persisted.fallenBackAt).toBeTypeOf("number");
    const day = Object.values(persisted.days)[0]!;
    expect(day.longDiffs).toBe(1);
    expect(day.fallenBackAt).toBe(persisted.fallenBackAt);

    // Subsequent sessions reading the same storage remain fallen back until cleared.
    const reloaded = createSideBySide({ store, now: clock.now, after: clock.after, flushAfterMs: 0 });
    expect(reloaded.isFallenBack()).toBe(true);
    expect(reloaded.compare({
      key: "conversations",
      copyValue: [],
      liveValue: [],
      ready: true,
    })).toEqual({ useCopy: false, differed: false, fallenBack: true });
  });

  test("a list compared again at every draw reads nothing twice, counts once, and still falls back after 10 s", () => {
    const clock = fakeClock();
    const sbs = createSideBySide({ store: null, now: clock.now, after: clock.after, flushAfterMs: 0 });
    let read = 0;
    let listed = 0;
    const row = (id: number, text: string) => ({ _id: `c${id}`, get text() { read++; return text; } });
    const shared = Array.from({ length: 100 }, (_, id) => row(id, "same"));
    const liveValue = [...shared, row(100, "new")];
    const draw = (copyValue: unknown[]) => sbs.compare({
      key: "conversations", conversationIds: () => { listed++; return shared.map(({ _id }) => _id); }, platforms: ["imessage"], copyValue, liveValue, ready: true,
    });
    const copyValue = [...shared, row(100, "old")];
    expect(draw(copyValue)).toEqual({ useCopy: false, differed: true, fallenBack: false });
    expect(read).toBe(102);
    expect(listed).toBe(1);
    for (let second = 0; second < 9; second++) {
      clock.advance(1000);
      expect(draw(copyValue)).toEqual({ useCopy: false, differed: true, fallenBack: false });
    }
    expect({ read, listed }).toEqual({ read: 102, listed: 1 });
    clock.advance(1100);
    expect(sbs.isFallenBack()).toBe(true);
    expect(sbs.readRecord().days["2026-12-23"]).toMatchObject({ comparisons: 1, longDiffs: 1, conversations: shared.map(({ _id }) => hashConversationId(_id)) });
  });

  test("a value that changed is read again, whichever side it came from", () => {
    const sbs = createSideBySide({ store: null, flushAfterMs: 0 });
    const says = (text: string) => [{ _id: "c1", text }];
    const compare = (copyValue: unknown, liveValue: unknown) => sbs.compare({ key: "conversations", copyValue, liveValue, ready: true }).useCopy;
    const [copy, live] = [says("hi"), says("hi")];
    expect(compare(copy, live)).toBe(true);
    expect(compare(copy, says("edited"))).toBe(false);
    expect(compare(says("edited"), says("edited"))).toBe(true);
    expect(compare(says("older"), says("edited"))).toBe(false);
    expect(compare(copy, live)).toBe(true);
  });

  test("disconnecting cancels active diff timers so offline gaps never trip fallback", () => {
    const store = memoryStore();
    const clock = fakeClock();
    const sbs = createSideBySide({ store, now: clock.now, after: clock.after, flushAfterMs: 0 });

    sbs.compare({
      key: "conversations",
      copyValue: [{ _id: "c1", unreadCount: 1 }],
      liveValue: [{ _id: "c1", unreadCount: 0 }],
      ready: true,
    });
    clock.advance(5_000);
    // Network drops.
    sbs.setReady(false);
    clock.advance(20_000);
    expect(sbs.isFallenBack()).toBe(false);
  });

  const differ = { key: "conversations", copyValue: [{ _id: "c1", unreadCount: 1 }], liveValue: [{ _id: "c1", unreadCount: 0 }], ready: true };

  test("a server running other view code is corrected on screen but never counted or taken for a fault", () => {
    const store = memoryStore();
    const clock = fakeClock();
    const sbs = createSideBySide({ store, now: clock.now, after: clock.after, flushAfterMs: 0, views: "page" });
    sbs.setServer({ views: "page", version: 3 });
    // Convex is pushed first: its rows arrive, and then the word that it changed.
    expect(sbs.compare(differ)).toMatchObject({ useCopy: false, differed: true });
    sbs.setServer({ views: "newer", version: 3 });
    const before = store.raw();
    clock.advance(LONG_DIFF_MS * 60);
    expect(sbs.compare(differ)).toEqual({ useCopy: false, differed: true, fallenBack: false });
    expect(sbs.compare({ ...differ, liveValue: differ.copyValue })).toEqual({ useCopy: true, differed: false, fallenBack: false });
    expect(sbs.isFallenBack()).toBe(false);
    expect(store.raw()).toBe(before);

    // An older server that cannot say what it runs is treated the same way.
    sbs.setServer(null);
    sbs.compare(differ);
    clock.advance(LONG_DIFF_MS * 2);
    expect(sbs.isFallenBack()).toBe(false);

    // On the same code again, a lasting difference is a fault again.
    sbs.setServer({ views: "page", version: 3 });
    sbs.compare(differ);
    clock.advance(LONG_DIFF_MS + 100);
    expect(sbs.isFallenBack()).toBe(true);
  });

  test("before the server has said anything, a lasting difference still ends the use of the copy", () => {
    const clock = fakeClock();
    const sbs = createSideBySide({ store: null, now: clock.now, after: clock.after, flushAfterMs: 0 });
    sbs.compare(differ);
    clock.advance(LONG_DIFF_MS + 100);
    expect(sbs.isFallenBack()).toBe(true);
  });

  test("a fallen back device reads its copy again only when the copy version is raised, reloads included", () => {
    const store = memoryStore();
    const clock = fakeClock();
    const open = () => createSideBySide({ store, now: clock.now, after: clock.after, flushAfterMs: 0, views: "page" });
    const first = open();
    first.setServer({ views: "page", version: 3 });
    first.compare(differ);
    clock.advance(LONG_DIFF_MS + 100);
    expect(first.isFallenBack()).toBe(true);
    first.setServer({ views: "page", version: 3 });
    expect(first.isFallenBack()).toBe(true);

    const second = open();
    second.setServer({ views: "newer", version: 3 });
    expect(second.isFallenBack()).toBe(true);
    let told = 0;
    second.subscribe(() => { told++; });
    second.setServer({ views: "newer", version: 4 });
    expect(second.isFallenBack()).toBe(false);
    expect(told).toBe(1);
    expect(open().isFallenBack()).toBe(false);
    const day = Object.values((JSON.parse(store.raw()!) as SideBySideRecord).days)[0]!;
    expect(day.longDiffs, "the day it fell back stays on record").toBe(1);
    expect(day.fallenBackAt).toBeTypeOf("number");
  });

  test("a device that fell back before hearing the version waits for the next raise", () => {
    const store = memoryStore();
    const clock = fakeClock();
    const sbs = createSideBySide({ store, now: clock.now, after: clock.after, flushAfterMs: 0, views: "page" });
    sbs.compare(differ);
    clock.advance(LONG_DIFF_MS + 100);
    sbs.setServer({ views: "page", version: 7 });
    expect(sbs.isFallenBack()).toBe(true);
    sbs.setServer({ views: "page", version: 8 });
    expect(sbs.isFallenBack()).toBe(false);
  });
});

describe("compareKeys", () => {
  const row = (id: number, text = "hi") => ({ _id: `c${id}`, lastMessage: { text, dateCreated: id }, gmail: { historyId: `${Math.random()}`, subject: "s" }, gone: undefined });
  const equal = (a: unknown, b: unknown) => { const [x, y] = compareKeys(a, b); return x === y; };

  test("says two answers are equal exactly when their canonical JSON is", () => {
    const rows = [row(1), row(2), row(3)];
    const cases: [unknown, unknown][] = [
      [rows, [row(1), row(2), row(3)]],
      [rows, [row(1), row(2, "edited"), row(3)]],
      [rows, [row(2), row(1), row(3)]],
      [rows, [row(1), row(2)]],
      [rows, []],
      [{ rows, done: true }, { done: true, rows: [row(1), row(2), row(3)] }],
      [{ rows, done: true }, { rows, done: false }],
      [{ rows, done: true }, { rows }],
      [{ rows: [], done: true }, []],
      [row(1), row(1)],
      [null, row(1)],
      [null, null],
    ];
    for (const [a, b] of cases) expect(equal(a, b), JSON.stringify([a, b])).toBe(canonicalCompareJson(a) === canonicalCompareJson(b));
  });

  test("reads only the rows that changed since the last time", () => {
    let read = 0;
    const counted = (id: number) => ({ _id: `r${id}`, get text() { read++; return "hi"; } });
    const rows = Array.from({ length: 500 }, (_, id) => counted(id));
    compareKeys(rows, rows);
    expect(read).toBe(500);
    compareKeys([...rows.slice(0, 499), counted(999)], rows);
    expect(read).toBe(501);
  });
});
