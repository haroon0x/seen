import type { ChatUsage } from "@shared/types";

export type LLMRole = "system" | "user" | "assistant" | "tool";

export interface LLMToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface LLMMessage {
  role: LLMRole;
  content: string;
  /** Set on assistant messages that requested tools. */
  toolCalls?: LLMToolCall[];
  /** Set on tool results. */
  toolCallId?: string;
  name?: string;
}

export interface LLMToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatOptions {
  model?: string;
  temperature?: number;
  maxOutputTokens?: number;
  tools?: LLMToolDef[];
  signal?: AbortSignal;
  /** Called by providers that support it, e.g. "chronicle" or "chat". */
  purpose?: string;
  /** OpenAI-compatible reasoning budget; ignored by providers that lack it. */
  reasoningEffort?: "none" | "low" | "medium" | "high";
}

export interface ChatResult {
  text: string;
  toolCalls: LLMToolCall[];
  usage: ChatUsage;
  model: string;
  finishReason: string;
}

export type LLMStreamEvent =
  | { type: "text"; text: string }
  | { type: "tool_call"; call: LLMToolCall }
  | { type: "usage"; usage: ChatUsage };

export interface LLMClient {
  readonly provider: string;
  readonly configured: boolean;
  chat(messages: LLMMessage[], options?: ChatOptions): Promise<ChatResult>;
  stream(messages: LLMMessage[], options?: ChatOptions): AsyncGenerator<LLMStreamEvent, ChatResult, void>;
  embed(texts: string[]): Promise<number[][]>;
}

export class LLMError extends Error {
  code: string;
  status?: number;
  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = "LLMError";
    this.code = code;
    this.status = status;
  }
}

export const EMPTY_USAGE: ChatUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

export function addUsage(a: ChatUsage, b: ChatUsage): ChatUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cachedTokens: a.cachedTokens + b.cachedTokens,
  };
}

/** Rough token estimate used only for prompt budgeting, never for billing. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
