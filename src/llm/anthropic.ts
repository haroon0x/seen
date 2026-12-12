import type { ChatUsage } from "@shared/types";
import { EMPTY_USAGE, LLMError } from "./types";
import type {
  ChatOptions,
  ChatResult,
  LLMClient,
  LLMMessage,
  LLMStreamEvent,
  LLMToolCall,
} from "./types";

export interface AnthropicOptions {
  baseUrl: string;
  apiKey?: string;
  model: string;
  provider?: string;
  temperature?: number;
  maxOutputTokens?: number;
  anthropicVersion?: string;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export interface AnthropicLLM extends LLMClient {
  readonly model: string;
}

type AnthropicBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string };

interface AnthropicMessage {
  role: "user" | "assistant";
  content: AnthropicBlock[];
}

/** Plaintext is only acceptable for a daemon on this machine. */
function assertSafeBaseUrl(raw: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new LLMError("invalid_config", `Invalid model base URL: ${raw}`);
  }
  if (url.protocol === "https:") return;
  if (url.protocol !== "http:") {
    throw new LLMError("invalid_config", "The model base URL must use https:// (http:// is allowed for loopback only)");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "127.0.0.1" || host === "localhost" || host === "::1") return;
  throw new LLMError(
    "insecure_base_url",
    "Plain http:// would send the API key in clear text. Use https://, or a loopback endpoint for a local model.",
  );
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_VERSION = "2023-06-01";

interface GuardedSignal {
  signal: AbortSignal;
  timedOut: () => boolean;
  cleanup: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function guardSignal(outer: AbortSignal | undefined, timeoutMs: number): GuardedSignal {
  const controller = new AbortController();
  let didTimeout = false;
  const timer = setTimeout(() => {
    didTimeout = true;
    controller.abort();
  }, Math.max(1, timeoutMs));
  const onAbort = (): void => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    timedOut: () => didTimeout,
    cleanup: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onAbort);
    },
  };
}

function toLLMError(error: unknown, guard: GuardedSignal): LLMError {
  if (error instanceof LLMError) return error;
  if (guard.timedOut()) return new LLMError("timeout", "The model request timed out");
  if (guard.signal.aborted) return new LLMError("aborted", "The model request was aborted");
  if (error instanceof Error && error.name === "AbortError") {
    return new LLMError("aborted", "The model request was aborted");
  }
  const message = error instanceof Error ? error.message : String(error);
  return new LLMError("http_error", `The model request failed: ${message}`);
}

function buildMessages(messages: LLMMessage[]): { system: string; messages: AnthropicMessage[] } {
  const systems: string[] = [];
  const out: AnthropicMessage[] = [];

  const append = (role: AnthropicMessage["role"], blocks: AnthropicBlock[]): void => {
    const last = out[out.length - 1];
    if (last && last.role === role) {
      last.content.push(...blocks);
      return;
    }
    out.push({ role, content: blocks });
  };

  for (const message of messages) {
    if (message.role === "system") {
      if (message.content.trim()) systems.push(message.content.trim());
      continue;
    }
    if (message.role === "tool") {
      append("user", [
        {
          type: "tool_result",
          tool_use_id: message.toolCallId ?? "",
          content: message.content,
        },
      ]);
      continue;
    }
    if (message.role === "assistant") {
      const blocks: AnthropicBlock[] = [];
      if (message.content.trim()) blocks.push({ type: "text", text: message.content });
      for (const call of message.toolCalls ?? []) {
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: call.arguments,
        });
      }
      if (blocks.length === 0) blocks.push({ type: "text", text: "" });
      append("assistant", blocks);
      continue;
    }
    append("user", [{ type: "text", text: message.content }]);
  }

  return { system: systems.join("\n\n"), messages: out };
}

export function createAnthropicLLM(options: AnthropicOptions): AnthropicLLM {
  const provider = options.provider ?? "anthropic";
  const base = options.baseUrl.replace(/\/+$/, "");
  const defaultModel = options.model;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const version = options.anthropicVersion ?? DEFAULT_VERSION;

  function headers(): Record<string, string> {
    const out: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
      "anthropic-version": version,
      ...options.headers,
    };
    if (options.apiKey) out["x-api-key"] = options.apiKey;
    return out;
  }

  async function readJson(response: Response): Promise<unknown> {
    const text = await response.text();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new LLMError("invalid_response", `Anthropic returned a non-JSON response`, response.status);
    }
  }

  async function httpError(response: Response): Promise<LLMError> {
    let detail = "";
    try {
      const text = await response.text();
      try {
        const parsed: unknown = JSON.parse(text);
        if (isRecord(parsed) && isRecord(parsed.error)) {
          const message = parsed.error.message;
          if (typeof message === "string") detail = message;
        }
      } catch {
        // Not JSON; fall back to the raw body.
      }
      if (!detail) detail = text;
    } catch {
      // ignore unreadable bodies
    }
    detail = detail.replace(/\s+/g, " ").trim().slice(0, 300);
    return new LLMError(
      "http_error",
      `Anthropic returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      response.status,
    );
  }

  async function chat(messages: LLMMessage[], chatOptions?: ChatOptions): Promise<ChatResult> {
    const guard = guardSignal(chatOptions?.signal, timeoutMs);
    const model = chatOptions?.model ?? defaultModel;
    try {
      const mapped = buildMessages(messages);
      const body: Record<string, unknown> = {
        model,
        max_tokens: chatOptions?.maxOutputTokens ?? options.maxOutputTokens ?? 1400,
        messages: mapped.messages,
      };
      const temperature = chatOptions?.temperature ?? options.temperature;
      if (temperature !== undefined) body.temperature = temperature;
      if (mapped.system) body.system = mapped.system;
      if (chatOptions?.tools && chatOptions.tools.length > 0) {
        body.tools = chatOptions.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters,
        }));
      }
      const response = await fetch(`${base}/messages`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(body),
        signal: guard.signal,
      });
      if (!response.ok) throw await httpError(response);
      const payload = await readJson(response);
      if (!isRecord(payload)) {
        throw new LLMError("invalid_response", "Anthropic returned an unexpected response shape");
      }
      if (isRecord(payload.error)) {
        const message = typeof payload.error.message === "string" ? payload.error.message : "unknown error";
        throw new LLMError("http_error", `Anthropic reported an error: ${message}`);
      }
      const content = payload.content;
      if (!Array.isArray(content)) {
        throw new LLMError("invalid_response", "Anthropic response has no content blocks");
      }
      let text = "";
      const toolCalls: LLMToolCall[] = [];
      for (const block of content) {
        if (!isRecord(block)) continue;
        if (block.type === "text" && typeof block.text === "string") {
          text += block.text;
        } else if (block.type === "tool_use") {
          const name = typeof block.name === "string" ? block.name : "";
          if (!name) continue;
          toolCalls.push({
            id: typeof block.id === "string" && block.id ? block.id : `tool_${toolCalls.length}`,
            name,
            arguments: isRecord(block.input) ? block.input : {},
          });
        }
      }
      if (!text && toolCalls.length === 0) {
        throw new LLMError("invalid_response", "Anthropic returned no text or tool calls");
      }
      return {
        text,
        toolCalls,
        usage: readUsage(payload.usage),
        model: typeof payload.model === "string" && payload.model ? payload.model : model,
        finishReason: typeof payload.stop_reason === "string" ? payload.stop_reason : "stop",
      };
    } catch (error) {
      throw toLLMError(error, guard);
    } finally {
      guard.cleanup();
    }
  }

  async function* stream(
    messages: LLMMessage[],
    chatOptions?: ChatOptions,
  ): AsyncGenerator<LLMStreamEvent, ChatResult, void> {
    const result = await chat(messages, chatOptions);
    const parts = result.text.match(/\S+\s*/g) ?? (result.text ? [result.text] : []);
    for (const part of parts) {
      if (chatOptions?.signal?.aborted) break;
      yield { type: "text", text: part };
    }
    for (const call of result.toolCalls) yield { type: "tool_call", call };
    yield { type: "usage", usage: result.usage };
    return result;
  }

  async function embed(): Promise<number[][]> {
    throw new LLMError("embeddings_unsupported", "Anthropic does not provide embeddings");
  }

  return {
    provider,
    configured: true,
    model: defaultModel,
    chat,
    stream,
    embed,
  };
}

function readUsage(value: unknown): ChatUsage {
  if (!isRecord(value)) return EMPTY_USAGE;
  return {
    inputTokens: toCount(value.input_tokens),
    outputTokens: toCount(value.output_tokens),
    cachedTokens: toCount(value.cache_read_input_tokens),
  };
}
