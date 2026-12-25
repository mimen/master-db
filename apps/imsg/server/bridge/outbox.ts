import { ConvexClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import type { CommandResult, CommaOutboxLane } from "../../../../convex/schema/comma/validators";
import { ChatCommands, UnknownSendError } from "../commands";
import type { Config } from "../config";
import type { Bodies, ConvexIngest, Results } from "./convex-ingest";
import type { MessageWriter } from "./live";
import { dispatchCommand } from "./commands";
import { CommandLease, LeaseLostError, type LeaseTimers } from "./commands/lease";
import type { AiContext, AiHandlers, CommandKind, HandlerMap, IMessageContext, IMessageHandlers } from "./commands/types";
import { RetryWork } from "./retry";

export type OutboxRow = Results["claim"][number];
const pendingOutbox = makeFunctionReference<"query", { bridgeKey: string; lane: CommaOutboxLane }, OutboxRow[]>("comma/outbox:pendingOutbox");
const LEASE_MS = 60_000;
/**
 * Refusals of one receipt before a plainer one is tried. With the ingest's own retries and RetryWork's backoff that is
 * about 35 seconds, well inside the three minutes a text waits behind it.
 */
const RECEIPT_REFUSALS = 5;

type LaneBase = Pick<IMessageContext, "row" | "signal" | "withLeaseRenewal">;
/** One lane this process executes: which commands renew their lease while they run, and how a row runs. */
export interface LaneExecutor {
  lane: CommaOutboxLane;
  longRunning(kind: CommandKind): boolean;
  execute(row: OutboxRow, base: LaneBase): Promise<CommandResult>;
}

/**
 * What to record when Convex refuses the receipt of a command that ran. A text that went out stays sent, so a retry
 * can't send it twice; it loses only its result. A client waits on every other result, so without it those end unknown.
 */
function plainerReceipts(row: OutboxRow, { result: _result, ...sent }: Bodies["complete"], reason: string): Bodies["complete"][] {
  return [
    ...(row.payload.kind === "send" ? [sent] : []),
    { ...sent, status: "unknown", error: `Completion rejected by Convex: ${reason}` },
  ];
}

/**
 * One lane's executor. It claims only its lane's rows and runs them one at a time, so a slow command
 * holds back only its own lane: a transcription never delays a send.
 */
class LaneDrain {
  readonly work: RetryWork;
  claimed: OutboxRow[] = [];
  private completion: Bodies["complete"] | null = null;
  private refusals = 0;
  private stopped = false;
  private lease: CommandLease | null = null;

  constructor(private executor: LaneExecutor, private deps: {
    ingest: Pick<ConvexIngest, "post">;
    now: () => number;
    leaseTimers?: LeaseTimers;
    executed: () => void;
  }) {
    this.work = new RetryWork(`outbox:${executor.lane}`, () => this.drain());
  }

  get lane(): CommaOutboxLane { return this.executor.lane; }

  private async drain(): Promise<void> {
    const { ingest } = this.deps;
    const now = this.deps.now;
    if (!this.claimed.length) {
      this.claimed = await ingest.post("claim", { now: now(), leaseMs: LEASE_MS, limit: 1, lane: this.lane });
    }
    const hadRows = this.claimed.length > 0;
    while (this.claimed.length && !this.stopped) {
      const row = this.claimed[0];
      if (!this.completion) {
        if ((row.leaseUntil ?? 0) <= now()) {
          this.claimed.shift();
          continue;
        }
        try {
          if (!row.claimToken) throw new Error("Claim has no fencing token");
          const lease = new CommandLease(() => ingest.post("renew", {
            clientKey: row.clientKey, claimToken: row.claimToken!, now: now(), leaseMs: LEASE_MS,
          }), this.deps.leaseTimers);
          this.lease = lease;
          if (this.executor.longRunning(row.payload.kind)) lease.start();
          const result = await this.executor.execute(row, { row, signal: lease.signal, withLeaseRenewal: (work) => lease.withRenewal(work) });
          await lease.check();
          this.completion = { clientKey: row.clientKey, claimToken: row.claimToken, status: "sent", result,
            ...("message" in result ? { resultGuid: result.message.guid } : {}) };
        } catch (error) {
          this.completion = { clientKey: row.clientKey, claimToken: row.claimToken ?? "",
            status: error instanceof UnknownSendError || error instanceof LeaseLostError ? "unknown" : "failed",
            error: error instanceof Error ? error.message : String(error) };
        }
        this.deps.executed();
      }
      // Keep the receipt and the batch until acknowledged; never repeat the side effect.
      await this.record(row, this.completion);
      this.refusals = 0;
      this.lease?.stop();
      this.lease = null;
      this.completion = null;
      this.claimed.shift();
    }
    if (hadRows && !this.stopped) this.work.request();
  }

  /**
   * Tells Convex how a command ended, and throws while the receipt still has to be kept. A receipt Convex will never take
   * must not wedge the lane, so a plainer one is tried. One that did not run has no outcome to lose: its lease expires.
   */
  private async record(row: OutboxRow, completion: Bodies["complete"]): Promise<void> {
    const reason = await this.refusal(row, completion);
    if (reason === null || completion.status !== "sent") return;
    for (const receipt of plainerReceipts(row, completion, reason)) if (await this.refusal(row, receipt) === null) return;
  }

  /**
   * Null once Convex has taken the receipt, or why it never will: HTTP 400, or a 5xx again and again while it answers for
   * the command's lease. An outage refuses both, and then this throws and the receipt is kept, since the plainer one
   * tried next could be what the end of the outage lets through: a text that went out, recorded as unknown.
   */
  private async refusal(row: OutboxRow, receipt: Bodies["complete"]): Promise<string | null> {
    const { ingest } = this.deps;
    const refusedAs = async (): Promise<string | null> => {
      try {
        await ingest.post("complete", receipt);
        return null;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/\bHTTP (400|5\d\d)\b/.test(message)) return message;
        throw error;
      }
    };
    const message = await refusedAs();
    if (message === null) return null;
    let refused: string | null = message;
    if (!/\bHTTP 400\b/.test(message)) {
      if (++this.refusals < RECEIPT_REFUSALS) throw new Error(message);
      await ingest.post("renew", { clientKey: row.clientKey, claimToken: row.claimToken ?? "", now: this.deps.now(), leaseMs: LEASE_MS });
      refused = await refusedAs();
    }
    if (refused !== null) console.error(`outbox:${this.lane} ${receipt.status} receipt refused for ${row.clientKey}: ${refused}`);
    return refused;
  }

  stop(): void {
    this.stopped = true;
    this.lease?.stop();
    this.work.stop();
  }
}

/**
 * The kinds that read the chat directory: they act on every service chat of a conversation, or check what arrived since
 * they were queued. Any other kind waiting for it would only hold up the texts behind it.
 */
const NEEDS_CHATS: ReadonlySet<CommandKind> = new Set([
  "markRead", "react", "delete", "deleteChat", "schedule", "editScheduled", "cancelScheduled", "sendScheduledNow",
]);

/** The iMessage lane: every command runs through the route Convex stamped on it, against BlueBubbles. */
export function imessageLane(deps: { writer: MessageWriter; commands: ChatCommands; handlers: IMessageHandlers }): LaneExecutor {
  const { writer, commands, handlers } = deps;
  return {
    lane: "imessage",
    longRunning: (kind) => (handlers as Partial<HandlerMap>)[kind]?.longRunning ?? false,
    execute: async (row, base) => {
      if (row.payload.kind !== "createChat" && !row.conversationId) throw new Error("Command requires a conversation");
      if (row.conversationId && !row.route) throw new Error("Command has no route");
      if (row.route && row.route.platform !== "imessage") throw new Error(`The iMessage lane can't run a ${row.route.platform} command`);
      const chatGuid = row.route?.chatGuid ?? null;
      if (row.payload.kind === "send") writer.rememberOutboxSend(row.clientKey);
      if (NEEDS_CHATS.has(row.payload.kind)) await writer.ensureChatsWarmed();
      base.signal.throwIfAborted();
      return dispatchCommand<IMessageContext>(handlers as HandlerMap, { ...base, chatGuid, commands, writer }, row.payload);
    },
  };
}

/** A model-work lane (ai, or aiBackground for precompute): reads and writes Convex by conversation id, never a platform. */
export function aiLane(deps: { ingest: Pick<ConvexIngest, "post">; handlers: AiHandlers; lane?: Extract<CommaOutboxLane, "ai" | "aiBackground"> }): LaneExecutor {
  const { ingest, handlers } = deps;
  return {
    lane: deps.lane ?? "ai",
    longRunning: (kind) => (handlers as Partial<HandlerMap>)[kind]?.longRunning ?? false,
    execute: async (row, base) => {
      if (row.payload.kind !== "clearSuggestionLearning" && !row.conversationId) throw new Error("Command requires a conversation");
      base.signal.throwIfAborted();
      return dispatchCommand<AiContext>(handlers as HandlerMap, { ...base, conversationId: row.conversationId ?? null, ingest }, row.payload);
    },
  };
}

/** Drains each lane this process executes, woken by its subscription to the lane's pending rows. */
export class OutboxBridge {
  private client: ConvexClient | null = null;
  private unsubscribes: (() => void)[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private lanes: LaneDrain[];
  lastExecutedAt: number | null = null;

  constructor(private deps: {
    config: Pick<Config, "convexCloudUrl" | "commaBridgeSecret">;
    ingest: Pick<ConvexIngest, "post">;
    lanes: LaneExecutor[];
    client?: ConvexClient;
    now?: () => number;
    backgroundServices?: boolean;
    leaseTimers?: LeaseTimers;
  }) {
    this.lanes = deps.lanes.map((executor) => new LaneDrain(executor, {
      ingest: deps.ingest, now: () => this.now(), leaseTimers: deps.leaseTimers, executed: () => { this.lastExecutedAt = this.now(); },
    }));
    const { convexCloudUrl, commaBridgeSecret } = deps.config;
    if (!convexCloudUrl || !commaBridgeSecret || deps.backgroundServices === false) return;
    const client = deps.client ?? new ConvexClient(convexCloudUrl);
    this.client = client;
    for (const drain of this.lanes) {
      this.unsubscribes.push(client.onUpdate(pendingOutbox, { bridgeKey: commaBridgeSecret, lane: drain.lane }, (rows) => {
        if (rows.length) drain.work.request();
      }, (error) => console.error(`comma outbox subscription (${drain.lane}): ${String(error)}`)));
    }
    // Expired claimed rows don't appear in pendingOutbox, including after a restart.
    this.timer = setInterval(() => this.request(), 30_000);
    this.timer.unref();
    this.request();
  }

  get inFlight(): number { return this.lanes.reduce((sum, drain) => sum + drain.claimed.length, 0); }
  get pending(): number { return this.lanes.reduce((sum, drain) => sum + drain.work.pending, 0) + this.inFlight; }
  async flush(): Promise<void> { await Promise.all(this.lanes.map((drain) => drain.work.flush())); }

  private now(): number { return (this.deps.now ?? Date.now)(); }
  private request(): void { for (const drain of this.lanes) drain.work.request(); }

  stop(): void {
    for (const drain of this.lanes) drain.stop();
    if (this.timer) clearInterval(this.timer);
    for (const unsubscribe of this.unsubscribes) unsubscribe();
    if (this.client) void this.client.close().catch((error) => console.error(`comma outbox close: ${String(error)}`));
  }
}
