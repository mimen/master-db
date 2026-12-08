import { expect, test } from "bun:test";

import { parseCli, runCli } from "./talk-item";

const calls = (argv: string[]) => {
  const seen: unknown[] = [];
  runCli(parseCli(argv), (fn, args) => { seen.push([fn, args]); return null; });
  return seen;
};

test("an item upserts with its target, repeated points and due", () => {
  expect(calls(["--bot", "uw27", "--id", "UW27-21", "--to", "iMessage;-;+14155552671", "--why", "Paid role", "--point", "Paid", "--point", "Dinner", "--due", "2026-12-08"])).toEqual([
    ["comma/talkItems:upsert", { bot: "uw27", itemId: "UW27-21", to: { chatGuid: "iMessage;-;+14155552671" }, why: "Paid role", points: ["Paid", "Dinner"], due: "2026-12-08" }],
  ]);
  expect(calls(["--bot", "uw27", "--id", "UW27-21", "--to", "+14155552671", "--why", "Paid role"])).toEqual([
    ["comma/talkItems:upsert", { bot: "uw27", itemId: "UW27-21", to: { address: "+14155552671" }, why: "Paid role" }],
  ]);
});

test("--done closes and --list lists for the bot", () => {
  expect(calls(["--bot", "uw27", "--id", "UW27-21", "--done"])).toEqual([["comma/talkItems:close", { bot: "uw27", itemId: "UW27-21" }]]);
  expect(calls(["--bot", "uw27", "--list"])).toEqual([["comma/talkItems:listForBot", { bot: "uw27" }]]);
});

test("missing flags fail before any run", () => {
  expect(() => parseCli(["--id", "X", "--done"])).toThrow("--bot");
  expect(() => parseCli(["--bot", "uw27", "--done"])).toThrow("--id");
  expect(() => parseCli(["--bot", "uw27", "--id", "X", "--to", "+14155552671"])).toThrow("--why");
});
