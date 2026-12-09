import { describe, expect, test } from "bun:test";
import type { AgentChatState, Chat, ChatId, CommandRow, Item } from "./convex-port";
import { resolveSelection, type Selection } from "./models";
import { fakeId, fakeQueries, sdkResult, settle } from "./query-fake";
import { AgentSession, SELECT_MS } from "./session";
import { IDLE_CLOSE_MS, type MessageCommand, SessionsCore, WAIT_CLOSE_MS } from "./sessions-core";

const CAP = 2;
type Live = { session: AgentSession };

/** The least an app adds to the core: a session per chat, a cap of two, and a message sent as its text. */
function harness() {
  const { query, queries } = fakeQueries();
  const claimed = new Set<string>();
  const items: { chatId: string; entry: Item["entry"] }[] = [];
  const states: { chatId: string; state: AgentChatState }[] = [];
  const logs: string[] = [];
  const hooks: { claim?: Promise<void>; start?: () => void } = {};
  let pending: CommandRow[] = [];
  let now = 1_000_000;
  let next = 0;
  const sessions = new class extends SessionsCore<Live> {
    protected now() { return now; }
    protected log(message: string) { logs.push(message); }
    protected async claimCommands(ids: CommandRow["_id"][]) {
      await hooks.claim;
      const rows = pending.filter((row) => ids.includes(row._id) && !claimed.has(row._id));
      rows.forEach((row) => claimed.add(row._id));
      // The subscription's next snapshot no longer holds a claimed row.
      queueMicrotask(() => this.receive(pending.filter((row) => !claimed.has(row._id))));
      return rows;
    }
    protected async writeItems(chatId: ChatId, batch: Item[]) { items.push(...batch.map(({ entry }) => ({ chatId, entry }))); }
    protected async writeState(chatId: ChatId, state: AgentChatState) { states.push({ chatId, state }); }
    protected async start(chatId: ChatId, _chat: Chat, selection: Selection): Promise<Live> {
      hooks.start?.();
      await this.evictTo(CAP);
      return {
        session: new AgentSession({
          sessionId: `session-${chatId}`, selection, options: {}, query, now: () => now,
          writeItems: (batch) => this.writeItems(chatId, batch), writeState: (state) => this.writeState(chatId, state), onError: (error) => logs.push(String(error)),
        }),
      };
    }
    protected async message({ chatId, chat }: CommandRow, command: MessageCommand, live: Live | undefined) {
      const target = await this.selected(chatId, chat, resolveSelection(command.model ?? "claude-opus-5-5", command.effort ?? "high"), live);
      await target.session.send(command.text, command.steer);
    }
  }();
  // Each app has its own chat and command fields; the core reads only the ones set here.
  const row = (chatId: string, command: object, state: AgentChatState = "pending") =>
    ({ _id: fakeId(`cmd${++next}`), chatId: fakeId(chatId), createdAt: next, command, chat: { state } }) as unknown as CommandRow;
  const send = async (chatId: string, command: object, state?: AgentChatState) => {
    pending = [...pending.filter((r) => !claimed.has(r._id)), row(chatId, command, state)];
    sessions.receive(pending);
    await sessions.flush();
    await settle();
  };
  const message = (text: string, selection: Partial<Selection> = {}) => ({ kind: "message", text, steer: false, model: "claude-opus-5-5", effort: "high", ...selection });
  const ask = (chatId: string, text = "hi") => send(chatId, message(text));
  /** Leaves the chat waiting on a question, and hands back the decision its tool call will get. */
  const waitOn = async (chatId: string, toolUseId: string) => {
    await ask(chatId, "add them");
    const decision = queries.at(-1)!.askTool("AskUserQuestion", { questions: [{ question: "Which list?", multiSelect: false, options: [{ label: "Freaquency" }] }] }, toolUseId);
    await settle();
    return { decision };
  };
  /** Holds every claim until released, so a command stays on its way. */
  const holdClaims = () => {
    let release = () => {};
    hooks.claim = new Promise<void>((resolve) => { release = resolve; });
    return release;
  };
  const of = (chatId: string) => ({
    state: states.filter((write) => write.chatId === chatId).at(-1)?.state,
    ends: items.filter((item) => item.chatId === chatId).map((item) => item.entry).filter((entry) => entry.kind === "turn_end"),
  });
  return { sessions, queries, logs, hooks, row, send, message, ask, waitOn, holdClaims, of, advance: (ms: number) => { now += ms; } };
}

const answer = (requestId: string) => ({ kind: "answer", requestId, answers: { "Which list?": "Freaquency" } });

describe("SessionsCore", () => {
  test("claims each pending command once and runs one chat's commands in order", async () => {
    const h = harness();
    await h.ask("a", "first");
    await h.ask("a", "second");
    h.sessions.receive([]);
    await h.sessions.flush();
    expect(h.queries).toHaveLength(1);
    expect(h.queries[0].sent.map((sent) => sent.message.content)).toEqual(["first", "second"]);
  });

  test("the sweep closes a session idle for ten minutes, and never a running turn", async () => {
    const h = harness();
    await h.ask("idle");
    h.queries[0].emit(sdkResult("r1", "hi"));
    await settle();
    await h.ask("busy", "long job");
    h.advance(IDLE_CLOSE_MS - 1);
    await h.sessions.sweep();
    expect(h.queries.map((query) => query.closed)).toEqual([false, false]);
    h.advance(IDLE_CLOSE_MS);
    await h.sessions.sweep();
    expect(h.queries.map((query) => query.closed)).toEqual([true, false]);
    expect<string[]>(h.sessions.liveChatIds).toEqual(["busy"]);
  });

  test("a question unanswered for 30 minutes is closed by the sweep, and its turn's end says why", async () => {
    const h = harness();
    const { decision } = await h.waitOn("a", "toolu_1");
    h.advance(WAIT_CLOSE_MS - 1);
    await h.sessions.sweep();
    expect(h.queries[0].closed).toBe(false);
    h.advance(1);
    await h.sessions.sweep();
    expect(h.queries[0].closed).toBe(true);
    expect(await decision).toMatchObject({ behavior: "deny" });
    expect(h.of("a")).toEqual({ state: "interrupted", ends: [expect.objectContaining({ outcome: "interrupted", error: expect.stringContaining("No answer came in 30 minutes") })] });
    expect(h.sessions.liveChatIds).toEqual([]);
  });

  test("an answer being claimed when the sweep runs still reaches its question", async () => {
    const h = harness();
    const { decision } = await h.waitOn("a", "toolu_1");
    h.advance(WAIT_CLOSE_MS);
    const release = h.holdClaims();
    const answering = h.send("a", answer("toolu_1"));
    await settle();
    await h.sessions.sweep();
    expect(h.queries[0].closed).toBe(false);
    release();
    await answering;
    expect(await decision).toMatchObject({ behavior: "allow", updatedInput: { answers: { "Which list?": "Freaquency" } } });
  });

  test("eviction passes over a session whose answer is on its way and closes another", async () => {
    const h = harness();
    const { decision } = await h.waitOn("oldest", "toolu_1");
    h.advance(60_000);
    await h.ask("busy", "long job");
    const release = h.holdClaims();
    const answering = h.send("oldest", answer("toolu_1"));
    await settle();
    await h.sessions.dispatch(h.row("new", h.message("third")));
    expect<string[]>(h.sessions.liveChatIds.sort()).toEqual(["new", "oldest"]);
    release();
    await answering;
    expect(await decision).toMatchObject({ behavior: "allow" });
  });

  test("when every session has a command on its way, eviction still makes room, oldest first", async () => {
    const h = harness();
    await h.waitOn("oldest", "toolu_1");
    h.advance(60_000);
    await h.waitOn("newer", "toolu_2");
    const release = h.holdClaims();
    const answering = [h.send("oldest", answer("toolu_1")), h.send("newer", answer("toolu_2"))];
    await settle();
    await h.sessions.dispatch(h.row("new", h.message("third")));
    expect<string[]>(h.sessions.liveChatIds.sort()).toEqual(["new", "newer"]);
    release();
    await Promise.all(answering);
  });

  test("a Stop after a message that never reached Claude leaves the chat failed", async () => {
    const h = harness();
    h.hooks.start = () => { throw new Error("no room"); };
    await h.ask("a");
    expect(h.of("a")).toEqual({ state: "failed", ends: [{ kind: "turn_end", outcome: "failed", error: "no room" }] });
    await h.send("a", { kind: "stop" }, "pending");
    expect(h.of("a").state).toBe("failed");
    await h.send("b", { kind: "stop" }, "running");
    expect(h.of("b").state).toBe("interrupted");
  });

  test("a switch the CLI never answers closes the session after SELECT_MS and fails the message", async () => {
    const h = harness();
    await h.ask("a", "first");
    h.queries[0].emit(sdkResult("r1", "ok"));
    await settle();
    h.queries[0].setModel = () => new Promise(() => {});
    const started = Date.now();
    await h.send("a", h.message("on sol", { model: "gpt-6.1-sol" }));
    expect(Date.now() - started).toBeGreaterThanOrEqual(SELECT_MS - 50);
    expect(h.queries).toHaveLength(1);
    expect(h.queries[0].closed).toBe(true);
    expect(h.of("a")).toEqual({ state: "failed", ends: [expect.anything(), expect.objectContaining({ outcome: "failed", error: expect.stringContaining(`within ${SELECT_MS} ms`) })] });
    expect(h.sessions.liveChatIds).toEqual([]);
  }, SELECT_MS + 5_000);
});
