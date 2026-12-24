import { expect, test } from "bun:test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { hearServerTerms } from "./server-terms";
import type { ServerTerms } from "./side-by-side";

test("the comparison hears every answer, and null from a server that has no such function", () => {
  const listeners = new Set<() => void>();
  let answer: () => ServerTerms | undefined = () => undefined;
  let asked = "";
  const client = {
    watchQuery: (ref: FunctionReference<"query">) => {
      asked = getFunctionName(ref);
      return {
        onUpdate: (run: () => void) => { listeners.add(run); return () => { listeners.delete(run); }; },
        localQueryResult: () => answer(),
        journal: () => undefined,
      };
    },
  } as unknown as Parameters<typeof hearServerTerms>[0];
  const heard: (ServerTerms | null)[] = [];
  const stop = hearServerTerms(client, { setServer: (terms) => { heard.push(terms); } });
  const tell = () => { for (const run of listeners) run(); };

  expect(asked).toBe("comma/copy:terms");
  expect(heard, "nothing is assumed before the first answer").toEqual([]);
  answer = () => { throw new Error("Could not find public function"); };
  tell();
  answer = () => ({ views: "a", version: 1 });
  tell();
  expect(heard).toEqual([null, { views: "a", version: 1 }]);
  stop();
  expect(listeners.size).toBe(0);
});
