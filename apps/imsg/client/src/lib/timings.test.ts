import { expect, test } from "bun:test";

import { saveTimings, TIMINGS_KEY } from "./timings";

function memory() {
  const data = new Map<string, string>();
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
}
const read = (store: ReturnType<typeof memory>) => JSON.parse(store.getItem(TIMINGS_KEY)!) as { days: Record<string, Record<string, number[]>> };

test("adds to the day already stored, so a second window keeps the first one's numbers", () => {
  const store = memory();
  saveTimings(store, [["open", 41.6]], new Date(2026, 11, 24, 9));
  saveTimings(store, [["open", 50], ["wake", 900]], new Date(2026, 11, 24, 10));
  expect(read(store).days).toEqual({ "2026-12-24": { open: [42, 50], wake: [900] } });
});

test("keeps 45 days and at most 400 of each wait a day", () => {
  const store = memory();
  for (let day = 1; day <= 60; day++) saveTimings(store, [["open", day]], new Date(2026, 0, day));
  expect(Object.keys(read(store).days).length).toBe(45);
  expect(Object.keys(read(store).days).includes("2026-01-01")).toBe(false);
  saveTimings(store, Array.from({ length: 500 }, () => ["search", 5] as const), new Date(2026, 5, 1));
  expect(read(store).days["2026-06-01"]!.search!.length).toBe(400);
});

test("an unreadable record starts over", () => {
  const store = memory();
  store.setItem(TIMINGS_KEY, "{broken");
  saveTimings(store, [["open", 7]], new Date(2026, 11, 24));
  expect(read(store).days["2026-12-24"]).toEqual({ open: [7] });
});
