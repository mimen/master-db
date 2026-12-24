import Anthropic from "@anthropic-ai/sdk";
import type { Result } from "../bluebubbles";
import type { AiConfig } from "../config";

interface GatewayContentBlock {
  type: string;
  text?: string;
}

interface GatewayResponse {
  content?: GatewayContentBlock[];
}

export interface CompleteOptions {
  system?: string;
  maxTokens?: number;
  /** Overrides the configured fast model. */
  model?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type GatewayFailureKind =
  | "provider"
  | "refusal"
  | "shared"
  | "timeout"
  | "invalid-output"
  | "schema-unsupported";

export interface GatewayFailure {
  kind: GatewayFailureKind;
  message: string;
  status: number | null;
  retryAfterMs: number | null;
}

export interface GatewayUsage {
  input: number;
  output: number;
}

export type GatewayResult<T> =
  | { ok: true; value: T; usage?: GatewayUsage }
  | { ok: false; error: GatewayFailure };

export interface StructuredOptions {
  model: string;
  maxTokens: number;
  timeoutMs: number;
  effort?: "low" | "medium" | "high";
  system?: string;
  /** Earlier turns of the conversation; the prompt is the next user turn. */
  history?: readonly { role: "user" | "assistant"; content: string }[];
  /** Aborts the call alongside the timeout. */
  signal?: AbortSignal;
}

/** Models that take adaptive thinking, and so an effort. */
const THINKING_MODELS: ReadonlySet<string> = new Set(["claude-opus-5", "claude-opus-5-5", "claude-opus-5-6", "claude-haiku-5-5"]);

/** Concatenates visible text blocks; thinking blocks intentionally drop out. */
export function extractText(body: GatewayResponse): string {
  return (body.content ?? [])
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text ?? "")
    .join("")
    .trim();
}

/** Recover the first balanced JSON array or object from model output. */
export function parseJsonBlock<T>(text: string): Result<T> {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidates = [fenced?.[1], trimmed].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    const source = candidate.trim();
    for (let cursor = 0; cursor < source.length; ) {
      const nextBracket = source.indexOf("[", cursor);
      const nextBrace = source.indexOf("{", cursor);
      const starts = [nextBracket, nextBrace].filter((index) => index >= 0);
      if (starts.length === 0) break;
      const start = Math.min(...starts);
      const opener = source[start];
      const closer = opener === "[" ? "]" : "}";
      let depth = 0;
      let inString = false;
      let escaped = false;
      let closedAt = -1;

      for (let index = start; index < source.length; index++) {
        const char = source[index];
        if (escaped) {
          escaped = false;
          continue;
        }
        if (char === "\\") {
          escaped = true;
          continue;
        }
        if (char === '"') inString = !inString;
        if (inString) continue;
        if (char === opener) depth++;
        else if (char === closer) {
          depth--;
          if (depth === 0) {
            closedAt = index;
            break;
          }
        }
      }
      if (closedAt >= 0) {
        try {
          return { ok: true, value: JSON.parse(source.slice(start, closedAt + 1)) as T };
        } catch {
          // Prose like "[Note: ...]" before JSON is not valid JSON; keep scanning past this token.
        }
      }
      cursor = start + 1;
    }
  }
  return { ok: false, error: "no parsable JSON in model output" };
}

export class Gateway {
  private client: Anthropic | null;
  private structuredUnsupported = new Set<string>();

  constructor(private config: AiConfig) {
    this.client = this.available
      ? new Anthropic({
          apiKey: config.gatewayKey,
          baseURL: config.gatewayUrl,
          maxRetries: 0,
        })
      : null;
  }

  get available(): boolean {
    return this.config.gatewayKey.length > 0;
  }

  async complete(prompt: string, options: CompleteOptions = {}): Promise<Result<string>> {
    if (!this.client) return { ok: false, error: "AI gateway key not configured" };
    const timeoutMs = options.timeoutMs ?? 30_000;
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    try {
      const response = await this.client.messages.create(
        {
          model: options.model ?? this.config.fastModel,
          max_tokens: options.maxTokens ?? 512,
          ...(options.system ? { system: options.system } : {}),
          messages: [{ role: "user", content: prompt }],
        },
        { signal, timeout: timeoutMs },
      );
      const text = extractText(response);
      return text ? { ok: true, value: text } : { ok: false, error: "empty completion" };
    } catch (error) {
      if (timeout.aborted) return { ok: false, error: `model timed out after ${timeoutMs / 1000}s` };
      return { ok: false, error: failureFrom(error).message };
    }
  }

  async completeJson<T>(prompt: string, options: CompleteOptions = {}): Promise<Result<T>> {
    const raw = await this.complete(prompt, options);
    if (!raw.ok) return raw;
    return parseJsonBlock<T>(raw.value);
  }

  async completeStructured<T>(
    prompt: string,
    schema: Anthropic.Messages.JSONOutputFormat["schema"],
    options: StructuredOptions,
  ): Promise<GatewayResult<T>> {
    if (!this.client) {
      return failure("shared", "AI gateway key not configured", null, null);
    }

    const structured = !this.structuredUnsupported.has(options.model);
    const first = await this.requestStructured<T>(prompt, schema, options, structured);
    if (first.ok || !structured || first.error.kind !== "schema-unsupported") return first;

    this.structuredUnsupported.add(options.model);
    return this.requestStructured<T>(prompt, schema, options, false);
  }

  private async requestStructured<T>(
    prompt: string,
    schema: Anthropic.Messages.JSONOutputFormat["schema"],
    options: StructuredOptions,
    structured: boolean,
  ): Promise<GatewayResult<T>> {
    if (!this.client) return failure("shared", "AI gateway key not configured", null, null);
    const timeout = AbortSignal.timeout(options.timeoutMs);
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    try {
      const response = await this.client.messages.create(
        {
          model: options.model,
          max_tokens: options.maxTokens,
          // The gateway marks the last block with a 1h TTL on Claude routes; a
          // top-level marker with any other TTL on that block is a 400. With
          // history the gateway adds breakpoints of its own and caches the
          // prefix itself, and a top-level marker is a 400 for a fifth one.
          ...(options.history?.length ? {} : { cache_control: { type: "ephemeral" as const, ttl: "1h" as const } }),
          ...(options.system ? { system: options.system } : {}),
          ...(THINKING_MODELS.has(options.model)
            ? {
                thinking: { type: "adaptive" as const },
                output_config: {
                  ...(options.effort ? { effort: options.effort } : {}),
                  ...(structured ? { format: { type: "json_schema" as const, schema } } : {}),
                },
              }
            : structured
              ? { output_config: { format: { type: "json_schema" as const, schema } } }
              : {}),
          messages: [...(options.history ?? []), { role: "user", content: prompt }],
        },
        // An explicit timeout also skips the SDK's streaming-required guard, which refuses a
        // non-streaming call once max_tokens implies more than ten minutes (32,000 does).
        { signal, timeout: options.timeoutMs },
      );
      if (response.stop_reason === "refusal") {
        return failure("refusal", "model refused the suggestion request", null, null);
      }
      const text = extractText(response);
      if (!text) return failure("invalid-output", "empty completion", null, null);
      const parsed = parseJsonBlock<T>(text);
      if (!parsed.ok) return failure("invalid-output", parsed.error, null, null);
      const { usage } = response;
      return { ...parsed, usage: { input: usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0), output: usage.output_tokens } };
    } catch (error) {
      // The SDK reports its caller's deadline as a bare "Request was aborted."
      if (timeout.aborted) return failure("timeout", `model timed out after ${options.timeoutMs / 1000}s`, null, null);
      const parsed = failureFrom(error);
      if (
        structured &&
        parsed.status === 400 &&
        /output_config|json_schema|structured output|format\.schema/i.test(parsed.message)
      ) {
        return failure("schema-unsupported", parsed.message, parsed.status, parsed.retryAfterMs);
      }
      return { ok: false, error: parsed };
    }
  }
}

function failureFrom(error: unknown): GatewayFailure {
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return { kind: "timeout", message: "suggestion model timed out", status: null, retryAfterMs: null };
  }
  if (error instanceof Anthropic.APIConnectionError) {
    const timeout = /timed? ?out|abort/i.test(error.message);
    return {
      kind: timeout ? "timeout" : "shared",
      message: error.message,
      status: null,
      retryAfterMs: null,
    };
  }
  if (error instanceof Anthropic.APIError) {
    const status = error.status ?? null;
    const message = error.message;
    const retryAfterMs = parseRetryAfter(error.headers?.get("retry-after") ?? null);
    if (status === 429 || /usage credits|quota|rate limit|upstream.*unavailable|model.*unavailable|unknown provider|provider.*model/i.test(message)) {
      return { kind: "provider", message, status, retryAfterMs };
    }
    if (
      (status === 401 || status === 403) &&
      /anthropic|claude|chatgpt|openai|provider|oauth|credential source/i.test(message)
    ) {
      return { kind: "provider", message, status, retryAfterMs };
    }
    return { kind: "shared", message, status, retryAfterMs };
  }
  return {
    kind: "shared",
    message: error instanceof Error ? error.message : String(error),
    status: null,
    retryAfterMs: null,
  };
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

function failure(
  kind: GatewayFailureKind,
  message: string,
  status: number | null,
  retryAfterMs: number | null,
): GatewayResult<never> {
  return { ok: false, error: { kind, message, status, retryAfterMs } };
}
