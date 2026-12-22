/**
 * Writes, closes or lists a bot's talk items: things Milad owes a conversation with a person. Comma
 * shows them in a strip under that conversation's header, the To talk to view, and Today when due.
 * Runs `bunx convex run` from the repo root, so it needs the Convex CLI's deployment access.
 *
 *   bun scripts/talk-item.ts --bot uw27 --id UW27-21 (--to <address|chatGuid|conversationId> | --person <personId>) --why "…"
 *     [--point "…" ...] [--due YYYY-MM-DD]
 *   bun scripts/talk-item.ts --bot uw27 --id UW27-21 --done
 *   bun scripts/talk-item.ts --bot uw27 --list
 *
 * Writing an item again replaces it and reopens it if closed. --list prints the bot's open items and
 * the ones closed in the last 14 days, with doneBy "milad" for the ones Milad tapped Done.
 */
import { parseArgs } from "node:util";

import { convexRun, parseTarget } from "./prepare-draft";

type Run = (fn: string, args: Record<string, unknown>) => unknown;

export function parseCli(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      bot: { type: "string" },
      id: { type: "string" },
      to: { type: "string" },
      person: { type: "string" },
      why: { type: "string" },
      point: { type: "string", multiple: true, default: [] },
      due: { type: "string" },
      done: { type: "boolean", default: false },
      list: { type: "boolean", default: false },
    },
  });
  const { bot, id: itemId } = values;
  if (!bot) throw new Error("--bot is required");
  if (values.list) return { kind: "list" as const, bot };
  if (!itemId) throw new Error("--id is required");
  if (values.done) return { kind: "done" as const, bot, itemId };
  if (values.to !== undefined && values.person !== undefined) {
    throw new Error("Pass either --to or --person, not both");
  }
  const toValue = values.to?.trim();
  const personValue = values.person?.trim();
  if (!toValue && !personValue) throw new Error("--to or --person is required");
  if (!values.why) throw new Error("--why is required");
  const to = personValue ? { personId: personValue } : parseTarget(toValue!);
  return {
    kind: "upsert" as const, bot, itemId, to, why: values.why,
    ...(values.point.length ? { points: values.point } : {}), ...(values.due ? { due: values.due } : {}),
  };
}

export function runCli(cli: ReturnType<typeof parseCli>, run: Run = convexRun) {
  switch (cli.kind) {
    case "list": return run("comma/talkItems:listForBot", { bot: cli.bot });
    case "done": return run("comma/talkItems:close", { bot: cli.bot, itemId: cli.itemId });
    case "upsert": {
      const { kind: _, ...args } = cli;
      return run("comma/talkItems:upsert", args);
    }
  }
}

if (import.meta.main) {
  console.log(JSON.stringify(runCli(parseCli(Bun.argv.slice(2)))));
}
