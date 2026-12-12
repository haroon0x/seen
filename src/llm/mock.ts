import { createHash } from "node:crypto";
import type { ChatResult, ChatOptions, LLMClient, LLMMessage, LLMStreamEvent } from "./types";

export interface MockLLMOptions {
  reply?: string | ((messages: LLMMessage[], options?: ChatOptions) => string);
  embedDim?: number;
  toolCall?: (messages: LLMMessage[], options?: ChatOptions) => ChatResult["toolCalls"];
  usage?: ChatResult["usage"];
  delayMs?: number;
}

/**
 * Deterministic local model. Used by tests, by `provider: "mock"` demos, and as
 * the shape reference when adding a real provider.
 */
export function createMockLLM(opts: MockLLMOptions = {}): LLMClient {
  const dim = opts.embedDim ?? 64;
  const reply = (messages: LLMMessage[], options?: ChatOptions): string => {
    if (typeof opts.reply === "function") return opts.reply(messages, options);
    if (typeof opts.reply === "string") return opts.reply;
    const last = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
    return `Mock Seen response. I heard: ${last.slice(0, 160)}`;
  };
  const usage = opts.usage ?? { inputTokens: 120, outputTokens: 40, cachedTokens: 0 };

  const client: LLMClient = {
    provider: "mock",
    configured: true,
    async chat(messages, options) {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      return {
        text: reply(messages, options),
        toolCalls: opts.toolCall ? opts.toolCall(messages, options) : [],
        usage,
        model: options?.model ?? "mock-1",
        finishReason: "stop",
      };
    },
    async *stream(messages, options): AsyncGenerator<LLMStreamEvent, ChatResult, void> {
      const text = reply(messages, options);
      const model = options?.model ?? "mock-1";
      const words = text.split(/(\s+)/);
      for (const word of words) {
        if (options?.signal?.aborted) break;
        yield { type: "text", text: word };
      }
      const result: ChatResult = {
        text,
        toolCalls: opts.toolCall ? opts.toolCall(messages, options) : [],
        usage,
        model,
        finishReason: "stop",
      };
      yield { type: "usage", usage };
      return result;
    },
    async embed(texts) {
      return texts.map((text) => {
        const vec = new Array<number>(dim).fill(0);
        const tokens = text.toLowerCase().match(/[a-z0-9_'-]+/g) ?? [];
        for (const token of tokens) {
          const h = createHash("sha256").update(token).digest();
          for (let i = 0; i < 4; i++) {
            const idx = ((h[i * 2] ?? 0) << 8) | (h[i * 2 + 1] ?? 0);
            vec[idx % dim] = (vec[idx % dim] ?? 0) + (h[8 + i]! % 2 === 0 ? 1 : -1);
          }
        }
        const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
        return vec.map((v) => v / norm);
      });
    },
  };
  return client;
}
