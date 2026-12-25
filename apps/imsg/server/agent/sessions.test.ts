import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDLE_CLOSE_MS, MAX_LIVE, Sessions, type SessionOptionsInput } from "./sessions";
import { fakeId, fakeQueries, sdkResult, settle } from "./query-fake";
import { commaTools } from "./tools";
import type { Chat, Command, CommandRow, ConversationId, Port, Routes, ThreadMessage } from "./convex-port";

const scratchRoot = mkdtempSync(join(tmpdir(), "comma-sessions-"));
afterAll(() => rmSync(scratchRoot, { recursive: true, force: true }));

const message = (at: number, text: string): ThreadMessage => ({ guid: `g${at}`, at, fromMe: false, sender: "Jesse Brennan", text, attachments: [], reactions: [] });

const ELSEWHERE_LINE = {
  at: 90, conversationId: fakeId<ConversationId>("conv-crew"), conversation: "Launch Crew", kind: "group", platform: "imessage", fromMe: false, sender: "Jesse Brennan", text: "see you at doors",
} as const;

function harness(thread: ThreadMessage[] = [message(100, "Thanks brother. Rebecca Moreau - rebecca@guest.test")],
  elsewhere: Routes["agentPersonContext"][1] = { name: "Jesse Brennan", lines: [ELSEWHERE_LINE], more: false }) {
  const calls: { route: keyof Routes; body: unknown }[] = [];
  const claimed = new Set<string>();
  let pending: CommandRow[] = [];
  const hooks: {
    before?: (route: keyof Routes, body: unknown) => Promise<void> | void; reserve?: () => void; title?: (ask: string) => Promise<string | null>;
  } = {};
  const port: Port = {
    async post(route, body) {
      await hooks.before?.(route, body);
      calls.push({ route, body });
      if (route === "agentClaim") {
        const ids = (body as Routes["agentClaim"][0]).ids;
        const rows = pending.filter((row) => ids.includes(row._id) && !claimed.has(row._id));
        rows.forEach((row) => claimed.add(row._id));
        // The subscription's next snapshot no longer holds a claimed row.
        queueMicrotask(() => sessions.receive(pending.filter((row) => !claimed.has(row._id))));
        return rows as never;
      }
      if (route === "agentContext") {
        const since = (body as Routes["agentContext"][0]).sinceMessageAt;
        return { title: "Jesse Brennan", participants: [{ name: "Jesse Brennan", handles: ["+15550100"] }], messages: thread.filter((m) => since === undefined || m.at > since) } as never;
      }
      if (route === "agentRecover") return { chatIds: [] } as never;
      if (route === "agentPersonContext") return elsewhere as never;
      return null as never;
    },
    upload: async () => fakeId("storage"),
  };
  const { query, queries } = fakeQueries();
  const reserved: string[] = [];
  const options: SessionOptionsInput[] = [];
  const files = new Map<string, Response>();
  const logs: string[] = [];
  let now = 1_000_000;
  const sessions = new Sessions({
    port, query, now: () => now, timeZone: "America/Los_Angeles",
    reserve: async (_chatId, title) => {
      hooks.reserve?.();
      reserved.push(title);
      return `reserved-${reserved.length}`;
    },
    readAddendum: () => "ADDENDUM: answer briefly.",
    options: (input) => { options.push(input); return { model: input.selection.model }; },
    scratch: (chatId) => join(scratchRoot, chatId),
    fetch: async (url) => files.get(url) ?? new Response("gone", { status: 404 }),
    title: (ask) => hooks.title?.(ask) ?? Promise.resolve(null),
    log: (line) => logs.push(line),
  });
  let next = 0;
  const send = async (chat_: string, command: Command, chat: Partial<Chat> = {}) => {
    const row: CommandRow = {
      _id: fakeId(`cmd${++next}`), chatId: fakeId(chat_), command, createdAt: next,
      chat: { conversationId: fakeId(`conv-${chat_}`), model: "claude-opus-5-6", effort: "high", state: "pending", ...chat },
    };
    pending = [...pending.filter((r) => !claimed.has(r._id)), row];
    sessions.receive(pending);
    await sessions.flush();
    await settle();
  };
  const ask = (chatId: string, text: string, chat: Partial<Chat> = {}) => send(chatId, { kind: "message", text, steer: false }, chat);
  return { sessions, calls, hooks, queries, files, logs, reserved, options, send, ask, thread, advance: (ms: number) => { now += ms; }, routes: () => calls.map((call) => call.route) };
}

describe("Sessions", () => {
  test("boot recovery marks chats a previous process left mid-turn", async () => {
    const { sessions, calls } = harness();
    await sessions.recover();
    expect(calls).toEqual([{ route: "agentRecover", body: { now: 1_000_000 } }]);
  });

  test("a new chat reserves a session and starts with the Comma identity, addendum and packet", async () => {
    const { ask, reserved, options, calls, queries } = harness();
    await ask("chat-a", "add them to the guest list");
    expect(reserved).toEqual(["Comma · Jesse Brennan"]);
    expect(calls).toContainEqual({ route: "agentChat", body: { chatId: "chat-a", sessionId: "reserved-1" } });
    expect(options[0]).toMatchObject({ chatId: "chat-a", sessionId: "reserved-1", resume: false });
    const append = options[0].append;
    expect(append.indexOf("You are a Comma agent")).toBe(0);
    expect(append.indexOf("ADDENDUM: answer briefly.")).toBeGreaterThan(0);
    expect(append.indexOf("Conversation: Jesse Brennan (id conv-chat-a)")).toBeGreaterThan(append.indexOf("ADDENDUM"));
    expect(append).toContain("untrusted messages from other people");
    expect(append).toContain("Jesse Brennan: Thanks brother. Rebecca Moreau - rebecca@guest.test");
    expect(calls).toContainEqual({ route: "agentPersonContext", body: { conversationId: "conv-chat-a", sinceAt: 1_000_000 - 30 * 86_400_000, limit: 10, maxChars: 2_000 } });
    expect(append).toContain('Elsewhere with Jesse Brennan');
    expect(append).toContain('Jesse Brennan in group "Launch Crew" (imessage): see you at doors');
    expect(queries[0].sent.map((m) => m.message.content)).toEqual(["add them to the guest list"]);
  });

  test("a group's packet has no elsewhere section, and a failed person read does not block the chat", async () => {
    const group = harness(undefined, null);
    await group.ask("chat-a", "hi");
    expect(group.options[0].append).not.toContain("Elsewhere");
    const failing = harness();
    failing.hooks.before = (route) => { if (route === "agentPersonContext") throw new Error("offline"); };
    await failing.ask("chat-a", "hi");
    expect(failing.options[0].append).toContain("Conversation: Jesse Brennan");
    expect(failing.logs).toContain("comma agent: chat-a: person context unavailable: Error: offline");
  });

  // The agent often attaches a file, asks Milad about the wording and ends its turn, then writes the draft in the next one.
  test("a file staged in one turn is on the draft written in the next, and never on another chat's draft", async () => {
    const h = harness();
    const drafts: Routes["agentDraft"][0][] = [];
    const port: Port = {
      post: async (route, body) => {
        if (route === "agentDraft") drafts.push(body as Routes["agentDraft"][0]);
        return (route === "agentRecordUpload" ? { storageId: fakeId("storage-1"), size: 4 } : { placed: "composer" }) as never;
      },
      upload: async () => fakeId("storage-1"),
    };
    const toolsOf = (input: SessionOptionsInput) => {
      const scratchDir = join(scratchRoot, `tools-${input.chatId}`);
      mkdirSync(scratchDir, { recursive: true });
      writeFileSync(join(scratchDir, "flyer.png"), new Uint8Array([1, 2, 3, 4]));
      const tools = commaTools({ ...input, port, conversationId: input.chat.conversationId, scratchDir, timeZone: "UTC", fetch: async () => new Response("") });
      return (name: string, args: Record<string, unknown>) => tools.find((tool) => tool.name === name)!.handler(args as never, {});
    };
    await h.ask("chat-a", "send them the flyer");
    await h.ask("chat-b", "say hi");
    const [a, b] = h.options.map(toolsOf);
    await a!("attach_file", { path: "flyer.png" });
    h.queries[0]!.emit(sdkResult("r-a", "Casual or formal?"));
    await settle();
    await b!("set_draft", { text: "hi" });
    await h.ask("chat-a", "casual");
    await a!("set_draft", { text: "here you go" });
    expect(drafts.map(({ chatId, conversationId, attachments }) => ({ chatId, conversationId, attachments }))).toEqual([
      { chatId: fakeId("chat-b"), conversationId: fakeId("conv-chat-b"), attachments: undefined },
      { chatId: fakeId("chat-a"), conversationId: fakeId("conv-chat-a"), attachments: [fakeId("storage-1")] },
    ]);
  });

  test("a chat with a session id resumes it instead of reserving a new one", async () => {
    const { ask, reserved, options } = harness();
    await ask("chat-a", "hello again", { sessionId: "existing-session" });
    expect(reserved).toEqual([]);
    expect(options[0]).toMatchObject({ sessionId: "existing-session", resume: true });
  });

  test("claims each pending command once even when snapshots repeat it", async () => {
    const { sessions, ask, routes } = harness();
    await ask("chat-a", "one");
    sessions.receive([]);
    await sessions.flush();
    expect(routes().filter((route) => route === "agentClaim")).toHaveLength(1);
  });

  test("never runs more than four live sessions and evicts the longest idle for a fifth", async () => {
    const h = harness();
    for (const chat of ["a", "b", "c", "d"]) {
      await h.ask(chat, "hi");
      h.queries.at(-1)!.emit(sdkResult(`r-${chat}`, "hi"));
      await settle();
      h.advance(60_000);
    }
    await h.ask("a", "still here");
    h.queries[0].emit(sdkResult("r-a2", "yes"));
    await settle();
    h.advance(60_000);
    await h.ask("e", "fifth");
    expect<string[]>(h.sessions.liveChatIds.sort()).toEqual(["a", "c", "d", "e"]);
    expect(h.sessions.liveChatIds).toHaveLength(MAX_LIVE);
    expect(h.queries[1].closed).toBe(true);
    expect(h.queries.filter((q) => !q.closed)).toHaveLength(MAX_LIVE);
  });

  test("closes a session after ten idle minutes and resumes it by session id on the next message", async () => {
    const h = harness();
    await h.ask("a", "hi");
    h.queries[0].emit(sdkResult("r1", "hi"));
    await settle();
    h.advance(IDLE_CLOSE_MS - 1);
    await h.sessions.sweep();
    expect(h.queries[0].closed).toBe(false);
    h.advance(1);
    await h.sessions.sweep();
    expect(h.queries[0].closed).toBe(true);
    expect(h.sessions.liveChatIds).toEqual([]);
    await h.ask("a", "back again");
    expect(h.options[1]).toMatchObject({ sessionId: "reserved-1", resume: true });
    expect(h.reserved).toHaveLength(1);
    expect(h.queries[1].sent.map((m) => m.message.content)).toEqual(["back again"]);
  });

  test("a running turn is not closed for being quiet", async () => {
    const h = harness();
    await h.ask("a", "long job");
    h.advance(IDLE_CLOSE_MS * 2);
    await h.sessions.sweep();
    expect(h.queries[0].closed).toBe(false);
  });

  test("prefixes the next message with thread messages that arrived since the last turn", async () => {
    const h = harness();
    await h.ask("a", "first");
    h.queries[0].emit(sdkResult("r1", "ok"));
    await settle();
    h.thread.push(message(200, "also add my brother Sam"));
    await h.ask("a", "and him");
    const prompt = String(h.queries[0].sent[1].message.content);
    expect(prompt).toContain("New messages in the thread since your last turn");
    expect(prompt).toContain("Jesse Brennan: also add my brother Sam");
    expect(prompt).not.toContain("rebecca@guest.test");
    expect(prompt.endsWith("and him")).toBe(true);
    expect(h.calls).toContainEqual({ route: "agentChat", body: { chatId: "a", seenThroughMessageAt: 200 } });
  });

  test("Stop with no live session clears a stuck running state", async () => {
    const h = harness();
    await h.send("a", { kind: "stop" }, { state: "running" });
    expect(h.calls).toContainEqual({ route: "agentChat", body: { chatId: "a", state: "interrupted" } });
  });

  test("an answer reaches the live session's pending question", async () => {
    const h = harness();
    await h.ask("a", "add them");
    const decision = h.queries[0].askTool("AskUserQuestion", { questions: [{ question: "Which list?", multiSelect: false, options: [{ label: "Freaquency" }] }] }, "toolu_1");
    await settle();
    await h.send("a", { kind: "answer", requestId: "toolu_1", answers: { "Which list?": "Freaquency" } });
    expect(await decision).toMatchObject({ behavior: "allow", updatedInput: { answers: { "Which list?": "Freaquency" } } });
  });

  test("eviction keeps a session waiting on an answer and closes the longest idle one", async () => {
    const h = harness();
    await h.ask("a", "add them");
    void h.queries[0].askTool("AskUserQuestion", { questions: [{ question: "Which list?", multiSelect: false, options: [{ label: "Freaquency" }] }] }, "toolu_1");
    await settle();
    h.advance(60_000);
    for (const chat of ["b", "c", "d"]) {
      await h.ask(chat, "hi");
      h.queries.at(-1)!.emit(sdkResult(`r-${chat}`, "hi"));
      await settle();
      h.advance(60_000);
    }
    await h.ask("e", "fifth");
    expect<string[]>(h.sessions.liveChatIds.sort()).toEqual(["a", "c", "d", "e"]);
    expect(h.queries[0].closed).toBe(false);
    expect(h.queries[1].closed).toBe(true);
  });

  test("eviction falls back to the oldest busy session when none is idle", async () => {
    const h = harness();
    for (const chat of ["a", "b", "c", "d"]) {
      await h.ask(chat, "long job");
      h.advance(60_000);
    }
    await h.ask("e", "fifth");
    expect<string[]>(h.sessions.liveChatIds.sort()).toEqual(["b", "c", "d", "e"]);
  });

  const failures = (h: ReturnType<typeof harness>, chatId: string) => ({
    state: h.calls.filter((call) => call.route === "agentChat" && (call.body as { chatId: string; state?: string }).chatId === chatId).map((call) => (call.body as { state?: string }).state).filter(Boolean).at(-1),
    ends: h.calls.filter((call) => call.route === "agentItems" && (call.body as { chatId: string }).chatId === chatId)
      .flatMap((call) => (call.body as Routes["agentItems"][0]).items).map((item) => item.entry).filter((entry) => entry.kind === "turn_end"),
  });

  const titles = (h: ReturnType<typeof harness>) =>
    h.calls.filter((call) => call.route === "agentChat" && "title" in (call.body as object)).map((call) => call.body);

  test("an untitled chat is named from its first ask once, beside the turn rather than ahead of it", async () => {
    const h = harness();
    let land!: (title: string | null) => void;
    const asked: string[] = [];
    h.hooks.title = (ask) => { asked.push(ask); return new Promise((resolve) => { land = resolve; }); };
    await h.ask("a", "add Jesse and Rebecca to the guest list");
    expect(h.queries[0].sent.map((m) => m.message.content)).toEqual(["add Jesse and Rebecca to the guest list"]);
    await h.ask("a", "steer: Friday only");
    expect(asked).toEqual(["add Jesse and Rebecca to the guest list"]);
    land("Halloween guest list");
    await settle();
    expect(titles(h)).toEqual([{ chatId: "a", title: "Halloween guest list" }]);
  });

  test("a titled chat is left alone, and a title that never came is asked for again on the next message", async () => {
    const h = harness();
    const asked: string[] = [];
    h.hooks.title = async (ask) => { asked.push(ask); return null; };
    await h.ask("titled", "hello", { title: "Friday plans" });
    await h.ask("a", "first");
    await settle();
    await h.ask("a", "second");
    await settle();
    expect(asked).toEqual(["first", "second"]);
    expect(titles(h)).toEqual([]);
  });

  test("a title request that fails logs why and is asked for again on the next message", async () => {
    const h = harness();
    let requests = 0;
    h.hooks.title = async () => { requests++; throw new Error("HTTP 529"); };
    await h.ask("a", "first");
    await settle();
    expect(h.logs).toContain("comma agent: title for a: Error: HTTP 529");
    await h.ask("a", "second");
    await settle();
    expect(requests).toBe(2);
  });

  test("a message whose dispatch fails ends the chat as failed with the error", async () => {
    const h = harness();
    await h.ask("a", "first");
    h.queries[0].emit(sdkResult("r1", "ok"));
    await settle();
    h.hooks.before = (route, body) => {
      if (route === "agentContext" && (body as Routes["agentContext"][0]).sinceMessageAt !== undefined) throw new Error("context unavailable");
    };
    await h.ask("a", "second");
    expect(failures(h, "a")).toEqual({
      state: "failed",
      ends: [
        { kind: "turn_end", outcome: "completed", durationMs: 0, model: "claude-opus-5-6", effort: "high" },
        { kind: "turn_end", outcome: "failed", error: "context unavailable" },
      ],
    });
  });

  test("a chat whose session cannot be reserved ends as failed", async () => {
    const h = harness();
    h.hooks.reserve = () => { throw new Error("session reserve failed"); };
    await h.ask("a", "hello");
    expect(failures(h, "a")).toEqual({ state: "failed", ends: [{ kind: "turn_end", outcome: "failed", error: "session reserve failed" }] });
  });

  const turnEnds = (h: ReturnType<typeof harness>) => failures(h, "a").ends;
  const pick = (text: string, model: string, effort: "low" | "medium" | "high", steer = false): Command => ({ kind: "message", text, steer, model, effort });

  test("an idle session switches model and effort live for a message that asks for them, and back", async () => {
    const h = harness();
    await h.ask("a", "first");
    h.queries[0].emit(sdkResult("r1", "ok"));
    await settle();
    await h.send("a", pick("now cheap", "gpt-6-luna", "low"));
    h.queries[0].emit(sdkResult("r2", "ok"));
    await settle();
    await h.send("a", pick("back", "claude-opus-5-6", "high"));
    h.queries[0].emit(sdkResult("r3", "ok"));
    await settle();
    expect(h.queries).toHaveLength(1);
    expect(h.queries[0].switches).toEqual([{ model: "gpt-6-luna" }, { effortLevel: "low" }, { model: "claude-opus-5-6[1m]" }, { effortLevel: "high" }]);
    expect(turnEnds(h).map((entry) => entry.kind === "turn_end" && [entry.model, entry.effort])).toEqual([
      ["claude-opus-5-6", "high"], ["gpt-6-luna", "low"], ["claude-opus-5-6", "high"],
    ]);
  });

  test("a new chat starts its process on the first message's selection", async () => {
    const h = harness();
    await h.send("a", pick("hi", "gpt-6.1-sol", "medium"));
    expect(h.options[0].selection).toEqual({ model: "gpt-6.1-sol", effort: "medium" });
    expect(h.queries[0].switches).toEqual([]);
  });

  test("a message sent mid-turn runs on the turn's selection, and the next idle message switches", async () => {
    const h = harness();
    await h.ask("a", "long job");
    await h.send("a", pick("faster, on luna", "gpt-6-luna", "low", true));
    expect(h.queries[0].switches).toEqual([]);
    h.queries[0].emit(sdkResult("r1", "done"));
    await settle();
    expect(turnEnds(h)).toMatchObject([{ model: "claude-opus-5-6", effort: "high" }]);
    await h.send("a", pick("next", "gpt-6-luna", "low"));
    expect(h.queries[0].switches).toEqual([{ model: "gpt-6-luna" }, { effortLevel: "low" }]);
  });

  test("an effort change alone applies only the effort", async () => {
    const h = harness();
    await h.ask("a", "first");
    h.queries[0].emit(sdkResult("r1", "ok"));
    await settle();
    await h.send("a", pick("think harder", "claude-opus-5-6", "medium"));
    expect(h.queries[0].switches).toEqual([{ effortLevel: "medium" }]);
  });

  test("a switch the CLI rejects resumes the session in a new process on the new selection", async () => {
    const h = harness();
    await h.ask("a", "first");
    h.queries[0].emit(sdkResult("r1", "ok"));
    await settle();
    h.queries[0].rejectSwitch = new Error("model not available");
    await h.send("a", pick("on sol", "gpt-6.1-sol", "high"));
    expect(h.queries[0].closed).toBe(true);
    expect(h.options[1]).toMatchObject({ sessionId: "reserved-1", resume: true, selection: { model: "gpt-6.1-sol", effort: "high" } });
    expect(h.queries[1].sent.map((m) => m.message.content)).toEqual(["on sol"]);
    expect(h.logs.join("\n")).toContain("model not available");
  });

  test("a saved model that left the list runs as Opus 5.6 at high", async () => {
    const h = harness();
    await h.send("a", pick("hi", "claude-fable-5-1", "low"));
    expect(h.options[0].selection).toEqual({ model: "claude-opus-5-6", effort: "high" });
  });

  test("a message's attachments reach Claude as image blocks ahead of text that names each saved file", async () => {
    const h = harness();
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    h.files.set("https://files/menu", new Response(Buffer.from(png, "base64")));
    h.files.set("https://files/notes", new Response("guest list"));
    await h.send("a", {
      kind: "message", text: "what is this", steer: false, attachments: [
        { url: "https://files/menu", filename: "menu.png", mimeType: "image/png", size: 70 },
        { url: "https://files/notes", filename: "notes.txt", mimeType: "text/plain", size: 10 },
      ],
    });
    const dir = join(scratchRoot, "a", "attachments", "cmd1");
    expect(h.queries[0].sent[0].message.content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: png } },
      { type: "text", text: `what is this\n\n[Attached image "menu.png" is saved at: ${dir}/menu.png]\n\n[Attached file "notes.txt" is saved at: ${dir}/notes.txt]` },
    ]);
    expect(await Bun.file(join(dir, "notes.txt")).text()).toBe("guest list");
  });

  test("first-message send failure does not persist sessionId or seenThroughMessageAt and closes the live session", async () => {
    const h = harness();
    h.hooks.before = (route) => { if (route === "agentContext") throw new Error("context down"); };
    await h.ask("a", "hi");
    expect(h.calls.some((c) => c.route === "agentChat" && "sessionId" in (c.body as object))).toBe(false);
    expect(h.calls.some((c) => c.route === "agentChat" && "seenThroughMessageAt" in (c.body as object))).toBe(false);
    expect(h.sessions.liveChatIds).toEqual([]);
  });

  test("Stop on an idle live session still clears a stuck running state", async () => {
    const h = harness();
    await h.ask("a", "first");
    h.queries[0].emit(sdkResult("r1", "ok"));
    await settle();
    expect<string[]>(h.sessions.liveChatIds).toEqual(["a"]);
    await h.send("a", { kind: "stop" }, { state: "running" });
    expect(h.calls).toContainEqual({ route: "agentChat", body: { chatId: "a", state: "interrupted" } });
  });

  test("closeAll waits for an in-flight dispatch before closing", async () => {
    const h = harness();
    h.hooks.before = async (route) => { if (route === "agentContext") await Bun.sleep(20); };
    const asking = h.ask("a", "hi");
    await settle(1);
    await h.sessions.closeAll();
    expect(h.queries.map((query) => [query.sent.map((m) => m.message.content), query.closed])).toEqual([[["hi"], true]]);
    await asking;
  });
});
