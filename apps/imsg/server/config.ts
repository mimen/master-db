export interface Config {
  bbUrl: string;
  bbPassword: string;
  hostname: string;
  port: number;
  dbPath: string;
  /** Convex .convex.site URL for the identity-graph ingest route. Optional — contact sync is skipped if unset. */
  convexSiteUrl: string | null;
  /** Bearer secret for POST /identity/ingest-contacts. Optional — contact sync is skipped if unset. */
  appleContactsIngestSecret: string | null;
  /** Unset disables the Comma bridge. */
  commaBridgeSecret: string | null;
  /**
   * Convex .convex.cloud URL (the HTTP query API), used by the identity
   * mirror to pull the name directory. Distinct from convexSiteUrl above —
   * that's the .convex.site URL for the identity-sync ingest HTTP action.
   * Optional — the mirror is skipped if unset.
   */
  convexCloudUrl: string | null;
  /** IMSG_SERVER_SECRET, the server-only key for convex/identity/key.ts. Optional — the mirror is skipped if unset. */
  identityKey: string | null;
}

export interface WhisperConfig {
  /** Absolute path to whisper.cpp's whisper-cli (or compatible main binary). */
  binaryPath: string | null;
  /** Absolute path to a local multilingual ggml model. */
  modelPath: string | null;
  /** Ephemeral conversion/output directory; successful text is cached in the Overlay. */
  workDir: string;
}

export interface AiConfig {
  /** Local CLIProxyAPI gateway; Anthropic-messages shaped, GPT models behind it. */
  gatewayUrl: string;
  /** Empty string disables the AI surfaces rather than crashing the server. */
  gatewayKey: string;
  /** Fast-lane model for suggestions. Effort suffix is part of the id. */
  fastModel: string;
  /** Vault root, read for the profile blob and contact candidates. */
  vaultPath: string;
}

function loopbackHostname(): string {
  const hostname = Bun.env.HOST || "127.0.0.1";
  if (!["127.0.0.1", "::1", "localhost"].includes(hostname)) {
    throw new Error("HOST must be a loopback hostname because the imsg API has no application authentication");
  }
  return hostname;
}

function required(name: string): string {
  const value = Bun.env[name];
  if (!value) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

/**
 * The gateway key lives in an env var on machines provisioned by the Machine
 * Adapter, and in a dotfile on older ones. Read either; an absent key disables
 * the AI surfaces instead of failing startup, so the rest of the app still runs.
 */
export function loadGatewayKey(): string {
  const fromEnv = Bun.env.AI_GATEWAY_KEY ?? Bun.env.CLAUDE_GPT_GATEWAY_API_KEY;
  if (fromEnv) return fromEnv.trim();
  const home = Bun.env.HOME;
  if (!home) return "";
  try {
    return require("node:fs").readFileSync(`${home}/.cli-proxy-api-key`, "utf8").trim();
  } catch {
    return "";
  }
}

export function loadConfig(): Config {
  return {
    bbUrl: (Bun.env.BB_URL ?? "http://localhost:1234").replace(/\/$/, ""),
    bbPassword: required("BB_PASSWORD"),
    hostname: loopbackHostname(),
    port: Number(Bun.env.PORT ?? 8377),
    dbPath: Bun.env.DB_PATH ?? "imsg.db",
    convexSiteUrl: Bun.env.CONVEX_SITE_URL?.replace(/\/$/, "") ?? null,
    appleContactsIngestSecret: Bun.env.APPLE_CONTACTS_INGEST_SECRET ?? null,
    convexCloudUrl: Bun.env.CONVEX_CLOUD_URL?.replace(/\/$/, "") ?? null,
    identityKey: Bun.env.IMSG_SERVER_SECRET?.trim() || null,
    commaBridgeSecret: Bun.env.COMMA_BRIDGE_SECRET?.trim() || null,
  };
}

/**
 * Scratch branch previews share the Mini's `.env` so `/api/convex-token` works,
 * but they must never start live outbox/chat.db/identity background workers
 * against production Convex alongside the main server.
 */
export function shouldRunBackgroundServices(env: Record<string, string | undefined>): boolean {
  if (env.COMMA_DISABLE_BACKGROUND_SERVICES === "1") return false;
  if (env.COMMA_BRANCH_MANIFEST_PATH?.trim()) return false;
  return true;
}

/** The AI process's model and Whisper settings; neither needs BlueBubbles. */
export function loadAiSettings(env: Record<string, string | undefined>, gatewayKey: string): { ai: AiConfig; whisper: WhisperConfig } {
  return {
    ai: {
      gatewayUrl: (env.AI_GATEWAY_URL ?? "http://127.0.0.1:8317").replace(/\/$/, ""),
      gatewayKey,
      fastModel: env.AI_FAST_MODEL ?? "gpt-5.6-luna(low)",
      vaultPath: env.AI_VAULT_PATH ?? `${env.HOME ?? ""}/Documents/milad-vault`,
    },
    whisper: {
      binaryPath: env.WHISPER_BINARY_PATH?.trim() || null,
      modelPath: env.WHISPER_MODEL_PATH?.trim() || null,
      workDir: env.WHISPER_WORK_DIR ?? ".cache/whisper",
    },
  };
}
