import { join } from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { userContent } from "./attachments";
import { ELSEWHERE, newestMessageAt, PACKET_MESSAGES, systemAppend, withThreadDelta } from "./context";
import type { AgentChatState, Chat, ChatId, CommandRow, ConversationId, Item, Port } from "./convex-port";
import { resolveSelection, type Selection } from "./models";
import { AgentSession, type QueryFactory } from "./session";
import { type MessageCommand, SessionsCore } from "./sessions-core";

export { IDLE_CLOSE_MS, WAIT_CLOSE_MS } from "./sessions-core";
export const MAX_LIVE = 4;

export type SessionOptionsInput = {
  chatId: ChatId;
  chat: Chat;
  selection: Selection;
  sessionId: string;
  resume: boolean;
  append: string;
  onTurnEnd?: (reset: () => void) => void;
};

export type SessionsDeps = {
  port: Port;
  query: QueryFactory;
  now: () => number;
  timeZone: string;
  /** Mints the Claude session id a new chat runs under. */
  reserve: (chatId: ChatId, title: string) => Promise<string>;
  readAddendum: () => string | null;
  options: (input: SessionOptionsInput) => Options;
  /** The chat's working directory; message attachments are saved under it. */
  scratch: (chatId: ChatId) => string;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** A title for a chat from its first ask, or null when none came back; a failure rejects with why. */
  title: (firstAsk: string) => Promise<string | null>;
  log?: (message: string) => void;
};

type Live = {
  session: AgentSession;
  conversationId: ConversationId;
  sessionId: string;
  sessionPersisted: boolean;
  seenThrough?: number;
  persistedSeen?: number;
};

/** Comma's live sessions: at most four, the longest idle evicted first. The shared core claims, orders and closes. */
export class Sessions extends SessionsCore<Live> {
  private sessionIds = new Map<ChatId, string>();
  /** Chats with a title request in flight or landed; a failed one leaves so the next ask retries. */
  private titling = new Set<ChatId>();

  constructor(private deps: SessionsDeps) { super(); }

  protected now() { return this.deps.now(); }
  protected log(message: string) { (this.deps.log ?? console.error)(`comma agent: ${message}`); }
  protected claimCommands(ids: CommandRow["_id"][]) { return this.deps.port.post("agentClaim", { ids }); }
  protected writeItems(chatId: ChatId, items: Item[]) { return this.deps.port.post("agentItems", { chatId, items }); }
  protected writeState(chatId: ChatId, state: AgentChatState) { return this.deps.port.post("agentChat", { chatId, state }); }

  /** Runs once at boot: chats a previous process left mid-turn become interrupted. */
  recover() {
    return this.deps.port.post("agentRecover", { now: this.deps.now() });
  }

  protected async message({ _id, chatId, chat }: CommandRow, command: MessageCommand, live: Live | undefined) {
    if (!chat.title) this.nameChat(chatId, command.text);
    const selection = resolveSelection(command.model ?? chat.model, command.effort ?? chat.effort);
    const target = await this.selected(chatId, chat, selection, live);
    try {
      const { text, nextSeen } = await this.readDelta(target, command.text);
      const dir = join(this.deps.scratch(chatId), "attachments", _id);
      const content = await userContent(text, command.attachments ?? [], { fetch: this.deps.fetch, dir });
      await target.session.send(content, command.steer);
      // Only persist sessionId and seenThroughMessageAt once turn dispatch succeeded, so a failed first send never bricks resume or skips unread messages.
      if (!target.sessionPersisted) {
        this.sessionIds.set(chatId, target.sessionId);
        target.sessionPersisted = true;
        await this.deps.port.post("agentChat", { chatId, sessionId: target.sessionId }).catch((error) => this.log(`${chatId}: persist sessionId: ${String(error)}`));
      }
      target.seenThrough = nextSeen;
      if (nextSeen !== undefined && nextSeen !== target.persistedSeen) {
        await this.deps.port.post("agentChat", { chatId, seenThroughMessageAt: nextSeen })
          .then(() => { target.persistedSeen = nextSeen; })
          .catch((error) => this.log(`${chatId}: persist seenThrough: ${String(error)}`));
      }
    } catch (error) {
      if (!target.sessionPersisted) await this.closeChat(chatId);
      throw error;
    }
  }

  /** Runs beside the turn, never ahead of it. */
  private nameChat(chatId: ChatId, ask: string) {
    if (this.titling.has(chatId)) return;
    this.titling.add(chatId);
    const failed = (reason: string) => {
      this.titling.delete(chatId);
      this.log(`title for ${chatId}: ${reason}`);
    };
    void this.deps.title(ask)
      .then(async (title) => title ? await this.deps.port.post("agentChat", { chatId, title }) : failed("none came back"))
      .catch((error) => failed(String(error)));
  }

  protected async start(chatId: ChatId, chat: Chat, selection: Selection): Promise<Live> {
    const { port, now } = this.deps;
    const [context, elsewhere] = await Promise.all([
      port.post("agentContext", { conversationId: chat.conversationId, limit: PACKET_MESSAGES }),
      port.post("agentPersonContext", {
        conversationId: chat.conversationId, sinceAt: now() - ELSEWHERE.days * 86_400_000, limit: ELSEWHERE.limit, maxChars: ELSEWHERE.maxChars,
      }).catch((error: unknown) => {
        this.log(`${chatId}: person context unavailable: ${String(error)}`);
        return null;
      }),
    ]);
    await this.evictTo(MAX_LIVE);
    const existing = chat.sessionId ?? this.sessionIds.get(chatId);
    const sessionId = existing ?? await this.deps.reserve(chatId, `Comma · ${context.title}`);
    const append = systemAppend({ addendum: this.deps.readAddendum(), conversationId: chat.conversationId, context, elsewhere, now: now(), timeZone: this.deps.timeZone });
    const turnEndCallbacks: (() => void)[] = [];
    const session = new AgentSession({
      sessionId,
      selection,
      options: this.deps.options({
        chatId, chat, selection, sessionId, resume: Boolean(existing), append,
        onTurnEnd: (reset) => turnEndCallbacks.push(reset),
      }),
      query: this.deps.query,
      now,
      writeItems: (items) => this.writeItems(chatId, items),
      writeState: (state) => this.writeState(chatId, state),
      onError: (error) => this.log(`${chatId}: ${String(error)}`),
      onTurnEnd: () => { for (const reset of turnEndCallbacks) reset(); },
    });
    return {
      session,
      conversationId: chat.conversationId,
      sessionId,
      sessionPersisted: Boolean(existing),
      seenThrough: newestMessageAt(context.messages, chat.seenThroughMessageAt),
      persistedSeen: chat.seenThroughMessageAt,
    };
  }

  private async readDelta(live: Live, text: string): Promise<{ text: string; nextSeen: number | undefined }> {
    const { port } = this.deps;
    const delta = live.seenThrough === undefined ? [] : (await port.post("agentContext", {
      conversationId: live.conversationId, sinceMessageAt: live.seenThrough, limit: PACKET_MESSAGES,
    })).messages.filter((message) => message.at > live.seenThrough!);
    return { text: withThreadDelta(text, delta, this.deps.timeZone), nextSeen: newestMessageAt(delta, live.seenThrough) };
  }
}
