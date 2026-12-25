import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { ChatId, ConversationId } from "./convex-port";
import { agentEnabled, childEnv, loadAgentConfig, queryOptions } from "./main";
import { fakeId } from "./query-fake";
import { commaServer } from "./tools";

const env = { CONVEX_CLOUD_URL: "https://x.convex.cloud/", CONVEX_SITE_URL: "https://x.convex.site", COMMA_BRIDGE_SECRET: "secret", HOME: "/Users/test" };

describe("comma agent main", () => {
  test("is enabled only by an explicit COMMA_AGENT_ENABLED", () => {
    expect(agentEnabled({})).toBe(false);
    expect(agentEnabled({ COMMA_AGENT_ENABLED: "false" })).toBe(false);
    expect(agentEnabled({ COMMA_AGENT_ENABLED: "0" })).toBe(false);
    expect(agentEnabled({ COMMA_AGENT_ENABLED: "true" })).toBe(true);
    expect(agentEnabled({ COMMA_AGENT_ENABLED: "1" })).toBe(true);
  });

  test("a disabled runner stays up and idles without a heartbeat", async () => {
    const child = Bun.spawn(["bun", "--no-env-file", join(import.meta.dir, "main.ts")], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      stderr: "pipe",
      stdout: "pipe",
    });
    await Bun.sleep(1500);
    const exited = child.exitCode !== null;
    child.kill();
    const stderr = await new Response(child.stderr).text();
    expect(exited).toBe(false);
    expect(stderr).toContain("idling without a heartbeat");
    expect(stderr).not.toContain("heartbeat:");
  });

  test("requires the Convex and gateway settings once enabled", () => {
    expect(() => loadAgentConfig({ ...env, COMMA_BRIDGE_SECRET: "" }, "key")).toThrow("COMMA_BRIDGE_SECRET");
    expect(() => loadAgentConfig(env, "")).toThrow("AI_GATEWAY_KEY");
    expect(loadAgentConfig(env, "key")).toMatchObject({
      convexCloudUrl: "https://x.convex.cloud",
      addendumPath: "/Users/mimen/Documents/milad-vault/ClaudeConfig/references/comma-agent.md",
      scratchRoot: "/Users/test/.local/share/comma-agent",
      gatewayUrl: "http://127.0.0.1:8317",
    });
  });

  test("builds the spike's SDK options on the message's selection, with claudex's model environment", () => {
    const config = loadAgentConfig(env, "gateway-key");
    const mcp = commaServer({ port: { post: async () => null as never, upload: async () => fakeId("") }, chatId: fakeId("c"), conversationId: fakeId("v"), scratchDir: "/tmp", timeZone: "UTC", fetch });
    const base = {
      chatId: fakeId<ChatId>("c"), sessionId: "s-1", append: "You are a Comma agent", cwd: "/tmp/c", mcp,
      env: childEnv(config, { PROCID: "comma:agent", PATH: "/bin", CLAUDE_CODE_SUBAGENT_MODEL: "x", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "1" }),
    };
    const chat = { conversationId: fakeId<ConversationId>("v"), model: "claude-opus-5-6", effort: "high" as const, state: "pending" as const };
    const selection = { model: "claude-opus-5-6", effort: "high" as const };
    const fresh = queryOptions({ ...base, chat, selection, resume: false });
    expect(fresh).toMatchObject({
      model: "claude-opus-5-6[1m]",
      effort: "high",
      disallowedTools: ["Artifact"],
      executable: "bun",
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      includePartialMessages: true,
      cwd: "/tmp/c",
      sessionId: "s-1",
      settings: {
        enabledPlugins: { "pstack@house": false, "ponytail@ponytail": false },
        modelSettings: { "muse-wonder-full-1.0": { autoCompactWindow: 1_000_000 } },
      },
      systemPrompt: { type: "preset", preset: "claude_code", append: "You are a Comma agent" },
      env: {
        ANTHROPIC_BASE_URL: "http://127.0.0.1:8317", ANTHROPIC_API_KEY: "gateway-key", COMMA_AGENT: "1", PATH: "/bin",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-6[1m]", ANTHROPIC_DEFAULT_HAIKU_MODEL: "gpt-6-luna(low)", CLAUDE_CODE_MAX_CONTEXT_TOKENS: "1050000",
      },
    });
    for (const name of ["PROCID", "CLAUDE_CODE_SUBAGENT_MODEL", "CLAUDE_CODE_AUTO_COMPACT_WINDOW"]) expect(fresh.env).not.toHaveProperty(name);
    expect(fresh.mcpServers).toHaveProperty("comma");
    const resumed = queryOptions({ ...base, chat, selection: { model: "gpt-6-luna", effort: "low" }, resume: true });
    expect(resumed).toMatchObject({ resume: "s-1", model: "gpt-6-luna", effort: "low" });
    expect(resumed).not.toHaveProperty("sessionId");
  });

  test("the Claude child gets the gateway key only as ANTHROPIC_API_KEY and none of the runner's secrets", () => {
    const config = loadAgentConfig(env, "gateway-key");
    const secrets = {
      COMMA_BRIDGE_SECRET: "s", BB_PASSWORD: "s", IMSG_SERVER_SECRET: "s", IMSG_IDENTITY_KEY: "s", AI_GATEWAY_KEY: "gateway-key",
      CLAUDE_GPT_GATEWAY_API_KEY: "gateway-key", OTHER_SECRET: "s", DB_PASSWORD: "s", DB_PASS: "s", GITHUB_TOKEN: "s",
      OPENAI_API_KEY: "s", SERVICE_CREDENTIAL: "s", CLOUD_CREDENTIALS: "s", GOOGLE_AUTH: "s",
    };
    const child = childEnv(config, { ...secrets, PATH: "/bin", HOME: "/Users/test", TOKEN_PATH: "/tmp/x", CLAUDE_CODE_ENABLE_TASKS: "1" });
    expect(child).toEqual({
      PATH: "/bin", HOME: "/Users/test", TOKEN_PATH: "/tmp/x",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:8317", ANTHROPIC_API_KEY: "gateway-key", COMMA_AGENT: "1",
      ANTHROPIC_DEFAULT_FABLE_MODEL: "claude-fable-5-1[1m]", ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-5-6[1m]",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-6[1m]", ANTHROPIC_DEFAULT_HAIKU_MODEL: "gpt-6-luna(low)", CLAUDE_CODE_MAX_CONTEXT_TOKENS: "1050000",
      CLAUDE_CODE_ENABLE_TODO_TOOLS: "1", CLAUDE_CODE_ENABLE_TASKS: "0",
    });
  });
});
