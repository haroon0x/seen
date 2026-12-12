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

export interface OpenAICompatibleOptions {
  /** Base URL ending in the API version, for example http://127.0.0.1:11434/v1 */
  baseUrl: string;
  apiKey?: string;
  model: string;
  embeddingModel?: string;
  provider?: string;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export interface OpenAICompatibleLLM extends LLMClient {
  readonly embeddingModel: string;
  readonly model: string;
}

const DEFAULT_TIMEOUT_MS = 120_000;

interface GuardedSignal {
  signal: AbortSignal;
  timedOut: () => boolean;
  cleanup: () => void;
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

function parseArguments(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function readUsage(value: unknown): ChatUsage {
  if (!isRecord(value)) return EMPTY_USAGE;
  const details = isRecord(value.prompt_tokens_details) ? value.prompt_tokens_details : null;
  return {
    inputTokens: toCount(value.prompt_tokens),
    outputTokens: toCount(value.completion_tokens),
    cachedTokens: toCount(details?.cached_tokens),
  };
}

function readToolCalls(value: unknown): LLMToolCall[] {
  if (!Array.isArray(value)) return [];
  const calls: LLMToolCall[] = [];
  for (const [index, raw] of value.entries()) {
    if (!isRecord(raw)) continue;
    const fn = isRecord(raw.function) ? raw.function : null;
    const name = typeof fn?.name === "string" ? fn.name : "";
    if (!name) continue;
    const rawArguments = typeof fn?.arguments === "string" ? fn.arguments : "";
    calls.push({
      id: typeof raw.id === "string" && raw.id ? raw.id : `call_${index}`,
      name,
      arguments: parseArguments(rawArguments),
    });
  }
  return calls;
}

function requestBody(
  messages: LLMMessage[],
  options: ChatOptions | undefined,
  defaults: { model: string; temperature?: number; maxOutputTokens?: number },
  stream: boolean,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: options?.model ?? defaults.model,
    messages: messages.map(serializeMessage),
  };
  const temperature = options?.temperature ?? defaults.temperature;
  if (temperature !== undefined) body.temperature = temperature;
  const maxTokens = options?.maxOutputTokens ?? defaults.maxOutputTokens;
  if (maxTokens !== undefined) body.max_tokens = maxTokens;
  if (options?.reasoningEffort) body.reasoning_effort = options.reasoningEffort;
  if (options?.tools && options.tools.length > 0) {
    body.tools = options.tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
  }
  if (stream) {
    body.stream = true;
    body.stream_options = { include_usage: true };
  }
  return body;
}

function serializeMessage(message: LLMMessage): Record<string, unknown> {
  if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: "assistant",
      content: message.content || null,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: {
          name: call.name,
          arguments: JSON.stringify(call.arguments ?? {}),
        },
      })),
    };
  }
  if (message.role === "tool") {
    const out: Record<string, unknown> = {
      role: "tool",
      content: message.content,
      tool_call_id: message.toolCallId ?? "",
    };
    if (message.name) out.name = message.name;
    return out;
  }
  return { role: message.role, content: message.content };
}

export function createOpenAICompatibleLLM(options: OpenAICompatibleOptions): OpenAICompatibleLLM {
  const provider = options.provider ?? "openai";
  const base = options.baseUrl.replace(/\/+$/, "");
  const defaultModel = options.model;
  const embeddingModel = options.embeddingModel ?? "";
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  function headers(extra?: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
      ...options.headers,
      ...extra,
    };
    if (options.apiKey) out.authorization = `Bearer ${options.apiKey}`;
    return out;
  }

  async function readJson(response: Response): Promise<unknown> {
    const text = await response.text();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new LLMError("invalid_response", `${provider} returned a non-JSON response`, response.status);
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
        // The body is not JSON; use the trimmed text below.
      }
      if (!detail) detail = text;
    } catch {
      // ignore unreadable bodies
    }
    detail = detail.replace(/\s+/g, " ").trim().slice(0, 300);
    return new LLMError(
      "http_error",
      `${provider} returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      response.status,
    );
  }

  async function chat(messages: LLMMessage[], chatOptions?: ChatOptions): Promise<ChatResult> {
    assertSafeBaseUrl(base);
    const guard = guardSignal(chatOptions?.signal, timeoutMs);
    const model = chatOptions?.model ?? defaultModel;
    try {
      const response = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(
          requestBody(messages, chatOptions, {
            model: defaultModel,
            temperature: options.temperature,
            maxOutputTokens: options.maxOutputTokens,
          }, false),
        ),
        signal: guard.signal,
      });
      if (!response.ok) throw await httpError(response);
      const payload = await readJson(response);
      if (!isRecord(payload)) {
        throw new LLMError("invalid_response", `${provider} returned an unexpected response shape`);
      }
      if (isRecord(payload.error)) {
        const message = typeof payload.error.message === "string" ? payload.error.message : "unknown error";
        throw new LLMError("http_error", `${provider} reported an error: ${message}`);
      }
      const choices = payload.choices;
      if (!Array.isArray(choices)) {
        throw new LLMError("invalid_response", `${provider} response has no choices`);
      }
      const first = choices[0];
      if (!isRecord(first)) {
        throw new LLMError("invalid_response", `${provider} response has no usable choice`);
      }
      const message = isRecord(first.message) ? first.message : null;
      if (!message) {
        throw new LLMError("invalid_response", `${provider} choice has no message`);
      }
      const text = typeof message.content === "string" ? message.content : "";
      const toolCalls = readToolCalls(message.tool_calls);
      return {
        text,
        toolCalls,
        usage: readUsage(payload.usage),
        model: typeof payload.model === "string" && payload.model ? payload.model : model,
        finishReason: typeof first.finish_reason === "string" ? first.finish_reason : "stop",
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
    const guard = guardSignal(chatOptions?.signal, timeoutMs);
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    const requestedModel = chatOptions?.model ?? defaultModel;
    let model = requestedModel;
    let finishReason = "stop";
    let usage: ChatUsage = EMPTY_USAGE;
    let text = "";
    const toolAcc = new Map<number, { id: string; name: string; arguments: string }>();
    let done = false;

    const applyChunk = (value: unknown): string => {
      if (!isRecord(value)) {
        throw new LLMError("invalid_response", `${provider} sent a malformed stream chunk`);
      }
      if (isRecord(value.error)) {
        const message = typeof value.error.message === "string" ? value.error.message : "stream error";
        throw new LLMError("http_error", `${provider} reported a stream error: ${message}`);
      }
      if (typeof value.model === "string" && value.model) model = value.model;
      if (value.usage !== undefined) usage = readUsage(value.usage);
      const choices = value.choices;
      if (!Array.isArray(choices)) return "";
      let deltaText = "";
      for (const choice of choices) {
        if (!isRecord(choice)) continue;
        if (typeof choice.finish_reason === "string") finishReason = choice.finish_reason;
        const delta = isRecord(choice.delta) ? choice.delta : null;
        if (!delta) continue;
        if (typeof delta.content === "string") deltaText += delta.content;
        const deltas = delta.tool_calls;
        if (!Array.isArray(deltas)) continue;
        for (const [position, raw] of deltas.entries()) {
          if (!isRecord(raw)) continue;
          const index = typeof raw.index === "number" ? raw.index : position;
          let accumulated = toolAcc.get(index);
          if (!accumulated) {
            accumulated = { id: "", name: "", arguments: "" };
            toolAcc.set(index, accumulated);
          }
          if (typeof raw.id === "string" && raw.id) accumulated.id = raw.id;
          const fn = isRecord(raw.function) ? raw.function : null;
          if (!fn) continue;
          if (typeof fn.name === "string" && fn.name) accumulated.name = fn.name;
          if (typeof fn.arguments === "string") accumulated.arguments += fn.arguments;
        }
      }
      return deltaText;
    };

    const handleLine = (rawLine: string): string => {
      const line = rawLine.replace(/\r$/, "");
      if (!line || line.startsWith(":")) return "";
      if (!line.startsWith("data:")) return "";
      const data = line.slice(5).trim();
      if (!data) return "";
      if (data === "[DONE]") {
        done = true;
        return "";
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        throw new LLMError("invalid_response", `${provider} sent malformed SSE data`);
      }
      return applyChunk(parsed);
    };

    try {
      assertSafeBaseUrl(base);
      const response = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: headers({ accept: "text/event-stream" }),
        body: JSON.stringify(
          requestBody(messages, chatOptions, {
            model: defaultModel,
            temperature: options.temperature,
            maxOutputTokens: options.maxOutputTokens,
          }, true),
        ),
        signal: guard.signal,
      });
      if (!response.ok) throw await httpError(response);
      if (!response.body) {
        throw new LLMError("invalid_response", `${provider} returned an empty stream`);
      }
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!done) {
        const read = await reader.read();
        if (read.done) break;
        buffer += decoder.decode(read.value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          const deltaText = handleLine(line);
          if (deltaText) {
            text += deltaText;
            yield { type: "text", text: deltaText };
          }
          if (done) break;
          newline = buffer.indexOf("\n");
        }
      }
      if (!done && buffer.trim()) {
        const deltaText = handleLine(buffer);
        if (deltaText) {
          text += deltaText;
          yield { type: "text", text: deltaText };
        }
      }
      const toolCalls: LLMToolCall[] = [];
      for (const [index, accumulated] of [...toolAcc.entries()].sort((a, b) => a[0] - b[0])) {
        if (!accumulated.name) continue;
        const call: LLMToolCall = {
          id: accumulated.id || `call_${index}`,
          name: accumulated.name,
          arguments: parseArguments(accumulated.arguments),
        };
        toolCalls.push(call);
        yield { type: "tool_call", call };
      }
      yield { type: "usage", usage };
      return { text, toolCalls, usage, model, finishReason };
    } catch (error) {
      throw toLLMError(error, guard);
    } finally {
      guard.cleanup();
      if (reader) {
        try {
          await reader.cancel();
        } catch {
          // The stream may already be closed.
        }
      }
    }
  }

  async function embed(texts: string[]): Promise<number[][]> {
    if (!embeddingModel) {
      throw new LLMError("embeddings_unsupported", `${provider} has no embedding model configured`);
    }
    if (texts.length === 0) return [];
    assertSafeBaseUrl(base);
    const guard = guardSignal(undefined, timeoutMs);
    try {
      const response = await fetch(`${base}/embeddings`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ model: embeddingModel, input: texts }),
        signal: guard.signal,
      });
      if (!response.ok) throw await httpError(response);
      const payload = await readJson(response);
      if (!isRecord(payload) || !Array.isArray(payload.data)) {
        throw new LLMError("invalid_response", `${provider} returned an invalid embedding response`);
      }
      const vectors: Array<number[] | null> = new Array<number[] | null>(texts.length).fill(null);
      let fallbackIndex = 0;
      for (const item of payload.data) {
        if (!isRecord(item) || !Array.isArray(item.embedding)) continue;
        const index = typeof item.index === "number" ? item.index : fallbackIndex;
        fallbackIndex += 1;
        if (index < 0 || index >= vectors.length) continue;
        const vector: number[] = [];
        for (const component of item.embedding) {
          if (typeof component !== "number" || !Number.isFinite(component)) {
            throw new LLMError("invalid_response", `${provider} returned a malformed embedding vector`);
          }
          vector.push(component);
        }
        if (vector.length === 0) continue;
        vectors[index] = vector;
      }
      if (vectors.some((vector) => vector === null)) {
        throw new LLMError("invalid_response", `${provider} returned an incomplete embedding response`);
      }
      return vectors as number[][];
    } catch (error) {
      throw toLLMError(error, guard);
    } finally {
      guard.cleanup();
    }
  }

  return { provider, configured: true, embeddingModel, model: defaultModel, chat, stream, embed };
}
