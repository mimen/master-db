import { expect, test } from "vitest";

import { countReads } from "./readCounter.vitest";
import { readTest } from "./readFixture.vitest";

const tag = (i: number) => ({ tag: i % 2 ? "odd" : "even", created_at: String(i) });

test("bills every index row walked up to the limit, filtered out or not, plus gets and patches", async () => {
  const t = readTest();
  const ids = await t.run(async (ctx) => {
    const out = [];
    for (let i = 0; i < 10; i++) out.push(await ctx.db.insert("tags", tag(i)));
    return out;
  });
  const run = <T>(fn: Parameters<typeof t.run<T>>[0]) => countReads(() => t.run(fn));

  // Five rows match; production reads all ten to find them.
  expect(await run((ctx) => ctx.db.query("tags").filter((q) => q.eq(q.field("tag"), "odd")).collect()))
    .toMatchObject({ examined: 10, matches: 5, docs: 10 });
  // The second odd row is the fourth in creation order.
  expect(await run((ctx) => ctx.db.query("tags").filter((q) => q.eq(q.field("tag"), "odd")).take(2)))
    .toMatchObject({ examined: 4, matches: 2 });
  expect(await run((ctx) => ctx.db.query("tags").first())).toMatchObject({ examined: 1, docs: 1 });
  // A page of three odd rows walks six rows; the next page starts after the cursor.
  const page = await run((ctx) => ctx.db.query("tags").filter((q) => q.eq(q.field("tag"), "odd"))
    .paginate({ numItems: 3, cursor: null }));
  expect(page).toMatchObject({ examined: 6, matches: 3, queries: 1 });
  expect(await run((ctx) => ctx.db.query("tags").filter((q) => q.eq(q.field("tag"), "odd"))
    .paginate({ numItems: 3, cursor: page.result.continueCursor }))).toMatchObject({ examined: 4, matches: 2 });
  expect(await run(async (ctx) => {
    await ctx.db.get(ids[0]!);
    await ctx.db.patch(ids[1]!, { tag: "x" });
    await ctx.db.replace(ids[2]!, tag(2));
    await ctx.db.insert("tags", tag(11));
    await ctx.db.delete(ids[3]!);
  })).toMatchObject({ gets: 1, patches: 2, writes: 2, examined: 0, docs: 3 });
});
