import { RetryWork } from "../bridge/retry";
import type { AgentChatState, Chat, ChatId, CommandRow, Item } from "./convex-port";
import type { Selection } from "./models";
import { turnEndItem } from "./normalize";
import { type AgentSession, SelectTimedOut } from "./session";

export const IDLE_CLOSE_MS = 10 * 60_000;
export const WAIT_CLOSE_MS = 30 * 60_000;

export type MessageCommand = Extract<CommandRow["command"], { kind: "message" }>;

/**
 * What every runner shares: claiming commands, running each chat's in order, and the life of its
 * sessions. An app extends it with its own writes, how a session starts, and what a message sends.
 */
export abstract class SessionsCore<Live extends { session: AgentSession }> {
  private live = new Map<ChatId, Live>();
  private chains = new Map<ChatId, Promise<void>>();
  private opening: Promise<unknown> = Promise.resolve();
  private latest: CommandRow[] = [];
  private requested = new Map<CommandRow["_id"], ChatId>();
  /** Chats whose last message never reached Claude; a Stop leaves them failed. */
  private failed = new Set<ChatId>();
  private work = new RetryWork("agent commands", () => this.claim());

  protected abstract now(): number;
  protected abstract log(message: string): void;
  protected abstract claimCommands(ids: CommandRow["_id"][]): Promise<CommandRow[]>;
  protected abstract writeItems(chatId: ChatId, items: Item[]): Promise<unknown>;
  protected abstract writeState(chatId: ChatId, state: AgentChatState): Promise<unknown>;
  /** Starts the chat's session. Starts run one at a time, so a cap checked here holds. */
  protected abstract start(chatId: ChatId, chat: Chat, selection: Selection): Promise<Live>;
  /** Sends a claimed message to the chat's session, taken from selected(). A throw ends the chat as failed. */
  protected abstract message(row: CommandRow, command: MessageCommand, live: Live | undefined): Promise<void>;

  get liveChatIds(): ChatId[] { return [...this.live.keys()]; }

  /** Feeds the pending-commands subscription in; claims and dispatches what is new. */
  receive(rows: CommandRow[]) {
    this.latest = rows;
    this.work.request();
  }

  /** Resolves once claimed commands are dispatched and every chat's queue has drained. */
  async flush() {
    await this.work.flush();
    while (this.chains.size) await Promise.all(this.chains.values());
  }

  private async claim() {
    const pending = new Set(this.latest.map((row) => row._id));
    for (const id of this.requested.keys()) if (!pending.has(id)) this.requested.delete(id);
    const rows = this.latest.filter((row) => !this.requested.has(row._id));
    if (!rows.length) return;
    for (const row of rows) this.requested.set(row._id, row.chatId);
    const ids = rows.map((row) => row._id);
    let claimed: CommandRow[];
    try {
      claimed = await this.claimCommands(ids);
    } catch (error) {
      for (const id of ids) this.requested.delete(id);
      throw error;
    }
    for (const row of claimed.sort((a, b) => a.createdAt - b.createdAt)) this.dispatch(row);
  }

  /** Commands for one chat run in order; different chats proceed independently. */
  dispatch(row: CommandRow): Promise<void> {
    const previous = this.chains.get(row.chatId) ?? Promise.resolve();
    const next = previous.then(() => this.handle(row)).catch((error) => this.log(`${row.command.kind} for ${row.chatId}: ${String(error)}`));
    this.chains.set(row.chatId, next);
    void next.then(() => { if (this.chains.get(row.chatId) === next) this.chains.delete(row.chatId); });
    return next;
  }

  private async handle(row: CommandRow) {
    const { chatId, chat, command } = row;
    const live = this.current(chatId);
    switch (command.kind) {
      case "message":
        this.failed.delete(chatId);
        try {
          await this.message(row, command, live);
        } catch (error) {
          await this.failChat(chatId, error);
        }
        return;
      case "answer":
        await live?.session.answer(command.requestId, command.answers);
        return;
      case "stop":
        if (live && "turn" in live.session.state) await live.session.interrupt();
        else if (!this.failed.has(chatId) && ["pending", "running", "waiting_input"].includes(chat.state)) await this.writeState(chatId, "interrupted");
        return;
      default:
        // Only close is left, in the apps that have it.
        command satisfies { kind: "close" };
        await this.closeChat(chatId);
    }
  }

  private current(chatId: ChatId): Live | undefined {
    const live = this.live.get(chatId);
    if (live && !live.session.live) this.live.delete(chatId);
    return live?.session.live ? live : undefined;
  }

  protected liveEntries(): [ChatId, Live][] {
    return [...this.live.keys()].flatMap((chatId) => {
      const live = this.current(chatId);
      return live ? [[chatId, live] as [ChatId, Live]] : [];
    });
  }

  /**
   * The live session on the message's selection. Every model runs on one gateway environment, so
   * a switch is live; when the CLI rejects one, the session resumes in a new process on the new
   * selection, and when the CLI never answers one, the session closes and the message fails.
   * A busy session keeps its turn's selection and switches at the next idle message.
   */
  protected async selected(chatId: ChatId, chat: Chat, selection: Selection, live: Live | undefined): Promise<Live> {
    if (!live) return await this.open(chatId, chat, selection);
    try {
      await live.session.select(selection);
      return live;
    } catch (error) {
      if (error instanceof SelectTimedOut) {
        await this.closeChat(chatId);
        throw error;
      }
      this.log(`live switch to ${selection.model} at ${selection.effort} failed for ${chatId}, resuming in a new process: ${String(error)}`);
      await this.closeChat(chatId);
      return await this.open(chatId, chat, selection);
    }
  }

  private open(chatId: ChatId, chat: Chat, selection: Selection): Promise<Live> {
    const opened = this.opening.then(async () => {
      const live = await this.start(chatId, chat, selection);
      this.live.set(chatId, live);
      return live;
    });
    this.opening = opened.catch(() => {});
    return opened;
  }

  /** A claimed message that never reached Claude ends its chat as failed, so the pane is not left pending. */
  private async failChat(chatId: ChatId, error: unknown) {
    this.log(`message for ${chatId}: ${String(error)}`);
    const message = error instanceof Error ? error.message : String(error);
    await this.writeItems(chatId, [turnEndItem(`dispatch-${crypto.randomUUID()}`, "failed", undefined, message)]);
    await this.writeState(chatId, "failed");
    this.failed.add(chatId);
  }

  /** A command the subscription shows, one being claimed, or one being handled. No close picks such a chat while another will do. */
  protected commandInFlight(chatId: ChatId): boolean {
    return this.chains.has(chatId) || this.latest.some((row) => row.chatId === chatId) || [...this.requested.values()].includes(chatId);
  }

  /**
   * Closes sessions until fewer than max are live. The longest-idle idle session goes first and a
   * busy one only when none is idle; one with a command on its way goes only when every session has one.
   */
  protected async evictTo(max: number) {
    const rank = ([chatId, { session }]: [ChatId, Live]) => 2 * Number(this.commandInFlight(chatId)) + Number(session.state.kind !== "idle");
    for (let entries = this.liveEntries(); entries.length >= max; entries = this.liveEntries()) {
      const [[chatId]] = entries.sort((a, b) => rank(a) - rank(b) || a[1].session.lastActivity - b[1].session.lastActivity);
      this.log(`evicting ${chatId} to stay within ${max} live sessions`);
      await this.closeChat(chatId);
    }
  }

  protected async closeChat(chatId: ChatId, reason?: string) {
    const live = this.live.get(chatId);
    this.live.delete(chatId);
    await live?.session.close(reason);
  }

  /** Closes sessions idle for ten minutes and questions unanswered for thirty; the next message resumes them by session id. */
  async sweep() {
    const now = this.now();
    for (const [chatId, live] of [...this.live]) {
      const { state } = live.session;
      if (!live.session.live) this.live.delete(chatId);
      else if (this.commandInFlight(chatId)) continue;
      else if (state.kind === "idle" && live.session.lastActivity <= now - IDLE_CLOSE_MS) await this.closeChat(chatId);
      else if (state.kind === "waiting_input" && state.since <= now - WAIT_CLOSE_MS) {
        await this.closeChat(chatId, "No answer came in 30 minutes, so this question was closed. Send a message to pick it up again.");
      }
    }
  }

  /** Stops claiming, gives in-flight dispatches up to graceMs to land, then closes every session. */
  async closeAll(graceMs = 5_000) {
    this.work.stop();
    await Promise.race([this.flush(), new Promise((resolve) => setTimeout(resolve, graceMs).unref())]);
    await Promise.all([...this.live.keys()].map((chatId) => this.closeChat(chatId)));
  }
}
