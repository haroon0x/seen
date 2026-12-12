import { randomUUID } from "node:crypto";
import type { SeenConfig } from "../config";
import { isLlmConfigured, resolveApiKey } from "../config";
import { createMockLLM } from "./mock";
import { createAnthropicLLM } from "./anthropic";
import { createOpenAICompatibleLLM } from "./openai";
import { EMPTY_USAGE, LLMError } from "./types";
import type { ChatOptions, ChatResult, LLMClient, LLMMessage, LLMStreamEvent } from "./types";

export const OPENCODE_GO_BASE_URL = "https://opencode.ai/inference/go/openai/v1";

export interface LlmStatus {
  provider: string;
  configured: boolean;
  chatModel: string;
  backgroundModel: string;
}

function unconfiguredLLM(provider: string): LLMClient {
  const error = (): never => {
    throw new LLMError("llm_not_configured", "No model provider is configured");
  };
  return {
    provider,
    configured: false,
    async chat(_messages: LLMMessage[], _options?: ChatOptions): Promise<ChatResult> {
      return error();
    },
    async *stream(
      _messages: LLMMessage[],
      _options?: ChatOptions,
    ): AsyncGenerator<LLMStreamEvent, ChatResult, void> {
      error();
      return { text: "", toolCalls: [], usage: EMPTY_USAGE, model: "", finishReason: "error" };
    },
    async embed(_texts: string[]): Promise<number[][]> {
      return error();
    },
  };
}

/**
 * Build the client for the saved settings. The client is deliberately cheap:
 * no network runs until a caller asks for a chat or an embedding.
 */
export function createLLM(config: SeenConfig): LLMClient {
  const provider = config.llm.provider;
  if (provider === "off") return unconfiguredLLM("off");
  if (provider === "mock") return createMockLLM();
  if (!isLlmConfigured(config)) return unconfiguredLLM(provider);

  const apiKey = resolveApiKey(config);
  if (provider === "opencode-go") {
    // OpenCode Go requires a per-conversation routing header on every request.
    // Seen keeps one session for the life of a client; settings changes create
    // a fresh client and therefore a fresh session.
    return createOpenAICompatibleLLM({
      baseUrl: config.llm.baseUrl.includes("opencode.ai") ? config.llm.baseUrl : OPENCODE_GO_BASE_URL,
      apiKey,
      model: config.llm.chatModel,
      embeddingModel: config.llm.embeddingModel,
      temperature: config.llm.temperature,
      maxOutputTokens: config.llm.maxOutputTokens,
      provider: "opencode-go",
      headers: { "x-opencode-session": randomUUID() },
    });
  }
  if (provider === "anthropic") {
    return createAnthropicLLM({
      baseUrl: config.llm.baseUrl,
      apiKey,
      model: config.llm.chatModel,
      temperature: config.llm.temperature,
      maxOutputTokens: config.llm.maxOutputTokens,
      provider: "anthropic",
    });
  }
  return createOpenAICompatibleLLM({
    baseUrl: config.llm.baseUrl || "https://api.openai.com/v1",
    apiKey,
    model: config.llm.chatModel,
    embeddingModel: config.llm.embeddingModel,
    temperature: config.llm.temperature,
    maxOutputTokens: config.llm.maxOutputTokens,
    provider: "openai",
  });
}

export function llmStatus(config: SeenConfig): LlmStatus {
  return {
    provider: config.llm.provider,
    configured: isLlmConfigured(config),
    chatModel: config.llm.chatModel,
    backgroundModel: config.llm.backgroundModel,
  };
}
