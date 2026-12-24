import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { query, type Options } from "@anthropic-ai/claude-agent-sdk";
import { loadGatewayKey } from "../config";
import { DEFAULT_ADDENDUM, readAddendum } from "./context";
import { convexPort, type Port } from "./convex-port";
import { sdkModel } from "./models";
import { Sessions, type SessionOptionsInput } from "./sessions";
import { chatTitle } from "./title";
import { commaServer } from "./tools";

export type AgentConfig = {
  convexCloudUrl: string;
  convexSiteUrl: string;
  commaBridgeSecret: string;
  gatewayUrl: string;
  gatewayKey: string;
  addendumPath: string;
  scratchRoot: string;
};

const HEARTBEAT_MS = 30_000;
const SWEEP_MS = 60_000;

export function agentEnabled(env: Record<string, string | undefined>): boolean {
  return ["1", "true", "yes"].includes(env.COMMA_AGENT_ENABLED?.trim().toLowerCase() ?? "");
}

export function loadAgentConfig(env: Record<string, string | undefined>, gatewayKey: string): AgentConfig {
  const required = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`comma agent: ${name} is unset`);
    return value.replace(/\/$/, "");
  };
  if (!gatewayKey) throw new Error("comma agent: AI_GATEWAY_KEY is unset");
  return {
    convexCloudUrl: required("CONVEX_CLOUD_URL"),
    convexSiteUrl: required("CONVEX_SITE_URL"),
    commaBridgeSecret: required("COMMA_BRIDGE_SECRET"),
    gatewayUrl: (env.AI_GATEWAY_URL ?? "http://127.0.0.1:8317").replace(/\/$/, ""),
    gatewayKey,
    addendumPath: env.COMMA_AGENT_ADDENDUM ?? DEFAULT_ADDENDUM,
    scratchRoot: env.COMMA_AGENT_SCRATCH ?? join(env.HOME ?? "", ".local/share/comma-agent"),
  };
}

const RUNNER_ONLY = new Set([
  "PROCID", "PROCID_REF", "PROCID_OFF",
  "COMMA_BRIDGE_SECRET", "BB_PASSWORD", "IMSG_SERVER_SECRET", "IMSG_IDENTITY_KEY", "AI_GATEWAY_KEY", "CLAUDE_GPT_GATEWAY_API_KEY",
]);
const SECRET_NAME = /_(SECRET|PASSWORD|PASS|TOKEN|KEY|CREDENTIAL|CREDENTIALS|AUTH)$/i;

// What the gateway launcher sets so one Claude Code process runs Claude and gateway models alike: the alias models subagents
// and Claude Code's own small calls resolve to, and the GPT window as the process-wide envelope.
const CLAUDEX_ENV = {
  ANTHROPIC_DEFAULT_FABLE_MODEL: "claude-fable-5-1[1m]",
  ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-5-6[1m]",
  ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-6[1m]",
  ANTHROPIC_DEFAULT_HAIKU_MODEL: "gpt-6-luna(low)",
  CLAUDE_CODE_MAX_CONTEXT_TOKENS: "1050000",
  // The bundled CLI turns task tools off for these models, and the Mini's user settings turn on
  // TaskCreate/TaskUpdate instead; the todos item reads TodoWrite (proven on Opus 5.6 and Luna).
  CLAUDE_CODE_ENABLE_TODO_TOOLS: "1",
  CLAUDE_CODE_ENABLE_TASKS: "0",
};
const CLAUDEX_CLEARED = ["CLAUDE_CODE_SUBAGENT_MODEL", "CLAUDE_CODE_AUTO_COMPACT_WINDOW"];
// claudex.settings.json: Muse is pinned below the envelope, at Meta's real window.
const MODEL_SETTINGS = { "muse-wonder-full-1.0": { autoCompactWindow: 1_000_000 } };

/** The Claude Code child gets the gateway credentials and none of the runner's own identity or secrets. */
export function childEnv(config: AgentConfig, env: Record<string, string | undefined>): Record<string, string | undefined> {
  const kept = Object.entries(env).filter(([name]) => !RUNNER_ONLY.has(name) && !SECRET_NAME.test(name) && !CLAUDEX_CLEARED.includes(name));
  return { ...Object.fromEntries(kept), ...CLAUDEX_ENV, ANTHROPIC_BASE_URL: config.gatewayUrl, ANTHROPIC_API_KEY: config.gatewayKey, COMMA_AGENT: "1" };
}

/**
 * The spike-proven SDK options (2026-10-20, SDK 0.3.304, all six models through the gateway; 2026-12-21, SDK 0.3.354, Opus, Sonnet and Luna), plus
 * thinking summaries as T3 requests them. Artifact is off as claudex has it: its schema's Unicode
 * property escapes fail OpenAI's function validator, and the tool list is fixed for the process,
 * so it stays off on Claude models too for a live switch to a gateway model to work.
 */
export function queryOptions(input: SessionOptionsInput & { cwd: string; env: Record<string, string | undefined>; mcp: ReturnType<typeof commaServer> }): Options {
  return {
    model: sdkModel(input.selection.model),
    effort: input.selection.effort,
    disallowedTools: ["Artifact"],
    thinking: { type: "adaptive", display: "summarized" },
    cwd: input.cwd,
    env: input.env,
    executable: "bun",
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    includePartialMessages: true,
    settings: { enabledPlugins: { "pstack@house": false, "ponytail@ponytail": false }, showThinkingSummaries: true, modelSettings: MODEL_SETTINGS },
    systemPrompt: { type: "preset", preset: "claude_code", append: input.append },
    mcpServers: { comma: input.mcp },
    ...(input.resume ? { resume: input.sessionId } : { sessionId: input.sessionId }),
  };
}

export function createSessions(config: AgentConfig, port: Port): Sessions {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const scratch = (chatId: string) => {
    const dir = join(config.scratchRoot, chatId);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  return new Sessions({
    port,
    query,
    now: Date.now,
    timeZone,
    reserve: async () => crypto.randomUUID(),
    readAddendum: () => readAddendum(config.addendumPath),
    scratch,
    fetch: (url, init) => fetch(url, init),
    title: (ask) => chatTitle(ask, { fetch: (url, init) => fetch(url, init), baseUrl: config.gatewayUrl, apiKey: config.gatewayKey }),
    options: (input) => {
      const cwd = scratch(input.chatId);
      const mcp = commaServer({
        port, chatId: input.chatId, conversationId: input.chat.conversationId, scratchDir: cwd, timeZone,
        fetch: (url, init) => fetch(url, init), onTurnEnd: input.onTurnEnd,
      });
      return queryOptions({ ...input, cwd, env: childEnv(config, process.env), mcp });
    },
  });
}

async function main() {
  if (!agentEnabled(Bun.env)) {
    console.error("comma agent: COMMA_AGENT_ENABLED is off; idling without a heartbeat");
    setInterval(() => {}, 1 << 30);
    return;
  }
  const config = loadAgentConfig(Bun.env, loadGatewayKey());
  mkdirSync(config.scratchRoot, { recursive: true });
  const convex = convexPort(config);
  const sessions = createSessions(config, convex.port);
  const recovered = await sessions.recover();
  console.error(`comma agent: started; recovered ${recovered.chatIds.length} interrupted chats`);
  const heartbeat = () => convex.port.post("agentHeartbeat", { now: Date.now() }).catch((error) => console.error(`comma agent heartbeat: ${String(error)}`));
  void heartbeat();
  const timers = [setInterval(heartbeat, HEARTBEAT_MS), setInterval(() => void sessions.sweep(), SWEEP_MS)];
  const unsubscribe = convex.subscribe((rows) => sessions.receive(rows));
  const shutdown = async () => {
    timers.forEach(clearInterval);
    unsubscribe();
    await sessions.closeAll();
    await convex.close();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
}

if (import.meta.main) await main();
