import { expect, test } from "bun:test";
import { makeFunctionReference, type FunctionReference } from "convex/server";

/** The browser tests' stand-in for Convex must keep Convex's own promise: once a save has settled, nothing older shows. */
if (process.env.COMMA_FIXTURE_STORE_CHILD !== "1") {
  test("an answer that began before a save is never shown after it", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir,
      env: { ...process.env, COMMA_FIXTURE_STORE_CHILD: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  }, 30_000);
} else {
  const { JSDOM } = await import("jsdom");
  const { createElement, useLayoutEffect } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { convexClient, useQuery } = await import("./convex.fixture");
  const dom = new JSDOM();
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });

  const read = makeFunctionReference<"query">("draft:get") as FunctionReference<"query", "public", { chat: string }, string>;
  const save = makeFunctionReference<"mutation">("draft:set") as FunctionReference<"mutation", "public", { chat: string; text: string }, null>;
  const until = async (done: () => boolean) => { while (!done()) await Bun.sleep(5); };

  for (const [chat, options] of [
    ["a save shown at once", { optimisticUpdate: (store, args) => { store.setQuery(read, { chat: args.chat }, args.text); } }],
    ["a save shown when it lands", undefined],
  ] satisfies Array<[string, Parameters<typeof convexClient.mutation<typeof save>>[2]]>) {
    test(chat, async () => {
      let stored = "before";
      let hold = false;
      let release: (() => void) | undefined;
      globalThis.fetch = (async (_url: string, init: { body: string }) => {
        const { name, args } = JSON.parse(init.body) as { name: string; args: { text: string } };
        if (name === "draft:set") {
          stored = args.text;
          return Response.json(null);
        }
        const answer = stored;
        if (hold) {
          hold = false;
          await new Promise<void>((resolve) => { release = resolve; });
        }
        return Response.json(answer);
      }) as unknown as typeof fetch;

      const shown: Array<string | undefined> = [];
      function Reader() {
        const text = useQuery(read, { chat });
        useLayoutEffect(() => { shown.push(text); }, [text]);
        return null;
      }
      const root = createRoot(dom.window.document.createElement("div"));
      // Two readers, each with its own poll, so one can answer while the other is held up.
      root.render([createElement(Reader, { key: "one" }), createElement(Reader, { key: "two" })]);
      await until(() => shown.at(-1) === "before");

      // One poll reads the old text, and its answer is slow to arrive.
      hold = true;
      await until(() => release !== undefined);
      await convexClient.mutation(save, { chat, text: "after" }, options);
      await until(() => shown.at(-1) === "after");
      const saved = shown.length;
      release!();
      // Long enough for the late answer to be drawn, and for the next poll to put it right.
      await Bun.sleep(700);
      root.unmount();
      expect(shown.slice(saved)).toEqual([]);
    }, 10_000);
  }
}
